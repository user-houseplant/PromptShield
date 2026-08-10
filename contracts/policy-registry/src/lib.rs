//! PolicyRegistry — the on-chain permission layer for PromptShield.
//!
//! Implements `docs/01-CONTRACT-SPEC.md`. No file contents, filenames, or keys ever
//! touch this contract: it stores only who may read which `fileId` until when, plus
//! a tamper-proof log of every access attempt.
//!
//! Two invariants carry the whole security story:
//!   * `verify_permission` is a view — free and fast, because every file read hits it.
//!   * `request_access` recomputes the verdict itself rather than accepting one, so
//!     the audit log is not merely as trustworthy as the gatekeeper reporting to it.

#![cfg_attr(not(any(test, feature = "export-abi")), no_main)]
extern crate alloc;

use alloc::vec::Vec;
use stylus_sdk::{
    alloy_primitives::{keccak256, Address, FixedBytes, U256, U64},
    alloy_sol_types::sol,
    prelude::*,
};

type Bytes32 = FixedBytes<32>;

sol_storage! {
    #[entrypoint]
    pub struct PolicyRegistry {
        mapping(bytes32 => Project) projects;
        mapping(bytes32 => Grant) grants;
        /// grantId -> fileId -> in scope
        mapping(bytes32 => mapping(bytes32 => bool)) grant_files;
        /// projectId -> agent -> current grantId (zero when none)
        mapping(bytes32 => mapping(address => bytes32)) active_grant;
    }

    pub struct Project {
        address owner;
        /// Only this address may write audit logs for the project.
        address gatekeeper;
        string manifest_cid;
        uint64 created_at;
    }

    pub struct Grant {
        bytes32 project_id;
        address agent;
        uint64 expires_at;
        bool revoked;
        /// Distinguishes "revoked" from "never existed" — both are all-zero otherwise.
        bool exists;
    }
}

sol! {
    event ProjectRegistered(bytes32 indexed project_id, address indexed owner, string manifest_cid);
    event ManifestUpdated(bytes32 indexed project_id, string new_cid);
    event PermissionGranted(
        bytes32 indexed grant_id,
        bytes32 indexed project_id,
        address indexed agent,
        uint64 expires_at,
        uint256 file_count
    );
    event PermissionRevoked(bytes32 indexed grant_id, bytes32 indexed project_id, uint64 revoked_at);
    event AccessRequested(
        bytes32 indexed project_id,
        address indexed agent,
        bytes32 grant_id,
        bytes32 file_id,
        bool allowed,
        uint64 timestamp
    );

    error ProjectExists();
    error ProjectNotFound();
    error NotOwner();
    error NotGatekeeper();
    error GrantNotFound();
    error InvalidAgent();
    error InvalidExpiry();
    error EmptyFileList();
}

#[derive(SolidityError)]
pub enum RegistryError {
    ProjectExists(ProjectExists),
    ProjectNotFound(ProjectNotFound),
    NotOwner(NotOwner),
    NotGatekeeper(NotGatekeeper),
    GrantNotFound(GrantNotFound),
    InvalidAgent(InvalidAgent),
    InvalidExpiry(InvalidExpiry),
    EmptyFileList(EmptyFileList),
}

#[public]
impl PolicyRegistry {
    /// Registers a project. `gatekeeper` is the only address permitted to write
    /// audit logs for it — without that restriction anyone could flood the trail
    /// with fabricated entries and the log would be worthless.
    pub fn register_project(
        &mut self,
        project_id: Bytes32,
        manifest_cid: alloc::string::String,
        gatekeeper: Address,
    ) -> Result<(), RegistryError> {
        if self.projects.getter(project_id).owner.get() != Address::ZERO {
            return Err(RegistryError::ProjectExists(ProjectExists {}));
        }
        let sender = self.vm().msg_sender();
        let now = self.vm().block_timestamp();

        let mut project = self.projects.setter(project_id);
        project.owner.set(sender);
        project.gatekeeper.set(gatekeeper);
        project.manifest_cid.set_str(&manifest_cid);
        project.created_at.set(U64::from(now));

        self.vm().log(ProjectRegistered {
            project_id,
            owner: sender,
            manifest_cid,
        });
        Ok(())
    }

    /// Points the project at a new manifest. Grants survive this, because `fileId`
    /// derives from the file's path rather than its contents.
    pub fn update_manifest(
        &mut self,
        project_id: Bytes32,
        new_cid: alloc::string::String,
    ) -> Result<(), RegistryError> {
        self.assert_owner(project_id)?;
        self.projects.setter(project_id).manifest_cid.set_str(&new_cid);
        self.vm().log(ManifestUpdated { project_id, new_cid });
        Ok(())
    }

    /// Grants `agent` read access to exactly `file_ids` until `expires_at`.
    ///
    /// Replaces any existing grant for this (project, agent) — see decision D2. The
    /// UI must therefore always submit the complete current file selection, since a
    /// partial one silently drops everything the user did not re-tick.
    pub fn grant_permission(
        &mut self,
        project_id: Bytes32,
        agent: Address,
        file_ids: Vec<Bytes32>,
        expires_at: u64,
    ) -> Result<Bytes32, RegistryError> {
        self.assert_owner(project_id)?;
        if agent == Address::ZERO {
            return Err(RegistryError::InvalidAgent(InvalidAgent {}));
        }
        if file_ids.is_empty() {
            return Err(RegistryError::EmptyFileList(EmptyFileList {}));
        }
        let now = self.vm().block_timestamp();
        if expires_at <= now {
            return Err(RegistryError::InvalidExpiry(InvalidExpiry {}));
        }

        // Supersede the previous grant so two grants can never both cover a file —
        // that would make the audit log ambiguous about which one authorized a read.
        let previous = self.active_grant.getter(project_id).get(agent);
        if previous != Bytes32::ZERO {
            let mut old = self.grants.setter(previous);
            old.revoked.set(true);
            self.vm().log(PermissionRevoked {
                grant_id: previous,
                project_id,
                revoked_at: now,
            });
        }

        let mut preimage = Vec::with_capacity(32 + 20 + 8);
        preimage.extend_from_slice(project_id.as_slice());
        preimage.extend_from_slice(agent.as_slice());
        preimage.extend_from_slice(&now.to_be_bytes());
        let grant_id = Bytes32::from(keccak256(&preimage));

        let file_count = file_ids.len();
        {
            let mut grant = self.grants.setter(grant_id);
            grant.project_id.set(project_id);
            grant.agent.set(agent);
            grant.expires_at.set(U64::from(expires_at));
            grant.revoked.set(false);
            grant.exists.set(true);
        }
        {
            let mut scope = self.grant_files.setter(grant_id);
            for file_id in file_ids {
                scope.setter(file_id).set(true);
            }
        }
        self.active_grant.setter(project_id).insert(agent, grant_id);

        self.vm().log(PermissionGranted {
            grant_id,
            project_id,
            agent,
            expires_at,
            file_count: U256::from(file_count),
        });
        Ok(grant_id)
    }

    /// Revokes a grant. Sets a flag rather than deleting — deletion would orphan the
    /// audit entries that reference this grant. Already-revoked is a no-op, so a UI
    /// that double-submits does not surface a confusing error.
    pub fn revoke_permission(&mut self, grant_id: Bytes32) -> Result<(), RegistryError> {
        let grant = self.grants.getter(grant_id);
        if !grant.exists.get() {
            return Err(RegistryError::GrantNotFound(GrantNotFound {}));
        }
        let project_id = grant.project_id.get();
        let already_revoked = grant.revoked.get();
        self.assert_owner(project_id)?;

        if already_revoked {
            return Ok(());
        }
        self.grants.setter(grant_id).revoked.set(true);
        self.vm().log(PermissionRevoked {
            grant_id,
            project_id,
            revoked_at: self.vm().block_timestamp(),
        });
        Ok(())
    }

    /// The hot path. Every file read calls this, so it must stay a view: free, no
    /// transaction, no waiting for a block.
    pub fn verify_permission(&self, grant_id: Bytes32, file_id: Bytes32) -> bool {
        self.check(grant_id, file_id)
    }

    /// Zero when the agent has no grant on this project.
    pub fn get_active_grant(&self, project_id: Bytes32, agent: Address) -> Bytes32 {
        self.active_grant.getter(project_id).get(agent)
    }

    pub fn get_project_owner(&self, project_id: Bytes32) -> Address {
        self.projects.getter(project_id).owner.get()
    }

    pub fn get_manifest_cid(&self, project_id: Bytes32) -> alloc::string::String {
        self.projects.getter(project_id).manifest_cid.get_string()
    }

    /// Writes the audit log.
    ///
    /// Takes no `grant_id` and no `allowed` flag deliberately. It resolves the grant
    /// itself, so the most important denial in the product — an agent with no grant
    /// at all — is expressible; and it recomputes the verdict, so the gatekeeper does
    /// not get to decide what the permanent record says.
    pub fn request_access(
        &mut self,
        project_id: Bytes32,
        agent: Address,
        file_id: Bytes32,
    ) -> Result<bool, RegistryError> {
        let project = self.projects.getter(project_id);
        if project.owner.get() == Address::ZERO {
            return Err(RegistryError::ProjectNotFound(ProjectNotFound {}));
        }
        if self.vm().msg_sender() != project.gatekeeper.get() {
            return Err(RegistryError::NotGatekeeper(NotGatekeeper {}));
        }

        let grant_id = self.active_grant.getter(project_id).get(agent);
        let allowed = grant_id != Bytes32::ZERO && self.check(grant_id, file_id);

        self.vm().log(AccessRequested {
            project_id,
            agent,
            grant_id,
            file_id,
            allowed,
            timestamp: self.vm().block_timestamp(),
        });
        Ok(allowed)
    }
}

impl PolicyRegistry {
    /// All four denial conditions in one place, so `verify_permission` and
    /// `request_access` can never drift apart.
    fn check(&self, grant_id: Bytes32, file_id: Bytes32) -> bool {
        let grant = self.grants.getter(grant_id);
        grant.exists.get()
            && !grant.revoked.get()
            && self.vm().block_timestamp() <= grant.expires_at.get().to::<u64>()
            && self.grant_files.getter(grant_id).get(file_id)
    }

    fn assert_owner(&self, project_id: Bytes32) -> Result<(), RegistryError> {
        let owner = self.projects.getter(project_id).owner.get();
        if owner == Address::ZERO {
            return Err(RegistryError::ProjectNotFound(ProjectNotFound {}));
        }
        if owner != self.vm().msg_sender() {
            return Err(RegistryError::NotOwner(NotOwner {}));
        }
        Ok(())
    }
}
