export interface ProjectFile {
  path: string;
  fileId: string;
  size: number;
}

export interface GatekeeperConfig {
  registry?: string;
  projectId?: string;
  demoAgent?: string;
}

export class GatekeeperClient {
  private baseUrl: string;

  constructor(baseUrl = 'http://localhost:8787') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async checkHealth(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/config`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async getConfig(): Promise<GatekeeperConfig> {
    const res = await fetch(`${this.baseUrl}/config`);
    if (!res.ok) throw new Error(`Gatekeeper /config status ${res.status}`);
    return (await res.json()) as GatekeeperConfig;
  }

  async getNonce(address: string): Promise<{ nonce: string; message: string }> {
    const res = await fetch(`${this.baseUrl}/auth/nonce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address }),
    });
    if (!res.ok) throw new Error(`Gatekeeper /auth/nonce status ${res.status}`);
    return (await res.json()) as { nonce: string; message: string };
  }

  async verifyAuth(address: string, nonce: string, signature: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address, nonce, signature }),
    });
    if (!res.ok) {
      const err = (await res.json()) as { error?: string };
      throw new Error(err.error || `Verification failed: ${res.status}`);
    }
    const data = (await res.json()) as { token: string };
    return data.token;
  }

  async getProject(projectId: string, token: string): Promise<{ projectName: string; files: ProjectFile[] }> {
    const res = await fetch(`${this.baseUrl}/project?projectId=${projectId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const err = (await res.json()) as { error?: string };
      throw new Error(err.error || `Failed to fetch project files: ${res.status}`);
    }
    return (await res.json()) as { projectName: string; files: ProjectFile[] };
  }
}
