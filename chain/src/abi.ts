/**
 * PolicyRegistry ABI.
 *
 * Function signatures come from `cargo stylus export-abi` — note that Rust's
 * snake_case is exposed as camelCase on-chain, so `grant_permission` is called as
 * `grantPermission`. Events are declared here by hand: `export-abi` emits a Solidity
 * *interface*, which carries functions and errors but not events, and the dashboard's
 * audit feed needs them to decode logs.
 */
export const POLICY_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'registerProject',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'manifest_cid', type: 'string' },
      { name: 'gatekeeper', type: 'address' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'updateManifest',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'new_cid', type: 'string' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'grantPermission',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'agent', type: 'address' },
      { name: 'file_ids', type: 'bytes32[]' },
      { name: 'expires_at', type: 'uint64' },
    ],
    outputs: [{ type: 'bytes32' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'revokePermission',
    inputs: [{ name: 'grant_id', type: 'bytes32' }],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'verifyPermission',
    inputs: [
      { name: 'grant_id', type: 'bytes32' },
      { name: 'file_id', type: 'bytes32' },
    ],
    outputs: [{ type: 'bool' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getActiveGrant',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'agent', type: 'address' },
    ],
    outputs: [{ type: 'bytes32' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getProjectOwner',
    inputs: [{ name: 'project_id', type: 'bytes32' }],
    outputs: [{ type: 'address' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'getManifestCid',
    inputs: [{ name: 'project_id', type: 'bytes32' }],
    outputs: [{ type: 'string' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'requestAccess',
    inputs: [
      { name: 'project_id', type: 'bytes32' },
      { name: 'agent', type: 'address' },
      { name: 'file_id', type: 'bytes32' },
    ],
    outputs: [{ type: 'bool' }],
    stateMutability: 'nonpayable',
  },

  // ---- events ----
  {
    type: 'event',
    name: 'ProjectRegistered',
    inputs: [
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'owner', type: 'address', indexed: true },
      { name: 'manifest_cid', type: 'string', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'ManifestUpdated',
    inputs: [
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'new_cid', type: 'string', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'PermissionGranted',
    inputs: [
      { name: 'grant_id', type: 'bytes32', indexed: true },
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'agent', type: 'address', indexed: true },
      { name: 'expires_at', type: 'uint64', indexed: false },
      { name: 'file_count', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'PermissionRevoked',
    inputs: [
      { name: 'grant_id', type: 'bytes32', indexed: true },
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'revoked_at', type: 'uint64', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'AccessRequested',
    inputs: [
      { name: 'project_id', type: 'bytes32', indexed: true },
      { name: 'agent', type: 'address', indexed: true },
      { name: 'grant_id', type: 'bytes32', indexed: false },
      { name: 'file_id', type: 'bytes32', indexed: false },
      { name: 'allowed', type: 'bool', indexed: false },
      { name: 'timestamp', type: 'uint64', indexed: false },
    ],
  },

  // ---- errors ----
  { type: 'error', name: 'ProjectExists', inputs: [] },
  { type: 'error', name: 'ProjectNotFound', inputs: [] },
  { type: 'error', name: 'NotOwner', inputs: [] },
  { type: 'error', name: 'NotGatekeeper', inputs: [] },
  { type: 'error', name: 'GrantNotFound', inputs: [] },
  { type: 'error', name: 'InvalidAgent', inputs: [] },
  { type: 'error', name: 'InvalidExpiry', inputs: [] },
  { type: 'error', name: 'EmptyFileList', inputs: [] },
] as const;
