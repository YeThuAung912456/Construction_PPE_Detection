import createClient from 'openapi-fetch';
import type { paths } from './generated';
import type { Camera, Incident, Settings, SiteData } from './types';

const baseUrl = import.meta.env.VITE_API_BASE_URL || '/api/v1';
const client = createClient<paths>({
  baseUrl,
  credentials: 'same-origin',
});

export const featureLabels = {
  live: 'Live view', overview: 'Overview', cameras: 'Cameras', incidents: 'Incidents',
  reports: 'Reports', models: 'AI models', settings: 'Settings',
};
export type Feature = keyof typeof featureLabels;
export type Account = { username: string; role: 'Owner' | 'Admin' | 'User'; features: Feature[] };
export class SessionExpired extends Error {}
export type DetectionPreview = {
  capturedAt: string; jpeg: string; width: number; height: number;
  objects?: { label: string; x?: number; y?: number; width: number; height: number }[];
  people: { x: number; y: number; width: number; height: number; hardHat: boolean; safetyVest: boolean }[];
};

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
  grants: (user: string) => accountRequest<string[]>('/accounts/' + encodeURIComponent(user) + '/models'),
  saveGrants: (user: string, models: string[]) => accountRequest<void>('/accounts/' + encodeURIComponent(user) + '/models', 'PUT', { models }),
  assignCamera: (id: string, username: string) => accountRequest<Camera>('/cameras/' + encodeURIComponent(id) + '/assignment','PUT',{ username }),
  configure: (id: string, modelId: string, tools: string[], sampleMs: number | null) => accountRequest<Camera>('/cameras/' + encodeURIComponent(id) + '/detection', 'PUT', { modelId, tools, sampleMs }),
  detectionPreview: (id: string) => accountRequest<DetectionPreview | undefined>(
    '/cameras/' + encodeURIComponent(id) + '/detections',
  ),
  session: () => accountRequest<Account>('/session'),
  login: (username: string, password: string) => accountRequest<Account>('/login', 'POST', { username, password }),
  logout: () => accountRequest<void>('/session', 'DELETE'),
  changePassword: (currentPassword: string, newPassword: string) =>
    accountRequest<void>('/account/password', 'PUT', { currentPassword, newPassword }),
  changeUsername: (currentPassword: string, username: string) =>
    accountRequest<void>('/account/username', 'PUT', { currentPassword, username }),
  accounts: () => accountRequest<Account[]>('/accounts'),
  createAccount: (username: string, password: string, role: 'Admin' | 'User') => accountRequest<Account>('/accounts', 'POST', { username, password, role }),
  updateFeatures: (username: string, features: Feature[]) =>
    accountRequest<void>('/accounts/' + encodeURIComponent(username) + '/features', 'PUT', { features }),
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
