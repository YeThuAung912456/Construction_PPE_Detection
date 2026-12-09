import createClient from 'openapi-fetch';
import type { paths } from './generated';
import type { Camera, Incident, Settings, SiteData } from './types';

const baseUrl = import.meta.env.VITE_API_BASE_URL || '/api/v1';
const client = createClient<paths>({
  baseUrl,
  credentials: 'same-origin',
});

export type Account = { username: string; role: 'Owner' | 'Admin' | 'User' };
export class SessionExpired extends Error {}

async function accountRequest<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(baseUrl + path, {
    method,
    credentials: 'same-origin',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.status === 401 && path !== '/login') throw new SessionExpired();
  if (!response.ok) throw new Error((await response.text()).trim() || 'The request failed.');
  return response.status === 204 ? undefined as T : response.json();
}

export const accessApi = {
  session: () => accountRequest<Account>('/session'),
  login: (username: string, password: string) => accountRequest<Account>('/login', 'POST', { username, password }),
  logout: () => accountRequest<void>('/session', 'DELETE'),
  accounts: () => accountRequest<Account[]>('/accounts'),
  createAccount: (username: string, password: string) => accountRequest<Account>('/accounts', 'POST', { username, password }),
  selectModel: (modelId: string) => accountRequest<{ modelId: string }>('/active-model', 'PUT', { modelId }),
};

function result<T>(response: { data?: T; response: Response }): T {
  if (response.response.status === 401) throw new SessionExpired();
  if (response.data !== undefined) return response.data;
  throw new Error('The API request failed (HTTP ' + response.response.status + ').');
}

export const siteApi = {
  async load(signal?: AbortSignal): Promise<SiteData> {
    return result(await client.GET('/dashboard', { signal }));
  },
  async addCamera(fields: Pick<Camera, 'name' | 'zone'> & Partial<Pick<Camera, 'modelId'>>): Promise<Camera> {
    return result(await client.POST('/cameras', { body: fields }));
  },
  async updateCamera(id: string, fields: Partial<Pick<Camera, 'status' | 'modelId'>>): Promise<Camera> {
    return result(await client.PATCH('/cameras/{id}', { params: { path: { id } }, body: fields }));
  },
  async updateIncident(id: string, status: Incident['status']): Promise<Incident> {
    return result(await client.PATCH('/incidents/{id}', { params: { path: { id } }, body: { status } }));
  },
  async updateSettings(settings: Settings): Promise<Settings> {
    return result(await client.PUT('/settings', { body: settings }));
  },
};
