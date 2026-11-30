import createClient from 'openapi-fetch';
import type { paths } from './generated';
import type { Camera, Incident, Settings, SiteData } from './types';

const client = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  credentials: 'same-origin',
});

function result<T>(response: { data?: T; response: Response }): T {
  if (response.data !== undefined) return response.data;
  throw new Error('The API request failed (HTTP ' + response.response.status + ').');
}

export const siteApi = {
  async load(signal?: AbortSignal): Promise<SiteData> {
    return result(await client.GET('/dashboard', { signal }));
  },
  async addCamera(fields: Pick<Camera, 'name' | 'zone' | 'modelId'>): Promise<Camera> {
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
