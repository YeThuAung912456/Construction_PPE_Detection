import createClient from 'openapi-fetch';
import type { paths } from './generated';
import { initialData } from './mock';
import type { Camera, Incident, Settings, SiteData } from './types';

const mock = import.meta.env.VITE_DATA_MODE !== 'api';
const client = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  credentials: 'same-origin',
});
const storageKey = 'siteguard-dashboard-v1';
let memory = initialData;

function readSite(): SiteData {
  try {
    const stored = localStorage.getItem(storageKey);
    return stored ? JSON.parse(stored) as SiteData : memory;
  } catch {
    return memory;
  }
}

function saveSite(site: SiteData) {
  memory = site;
  try { localStorage.setItem(storageKey, JSON.stringify(site)); } catch { /* This session remains usable. */ }
}

function result<T>(response: { data?: T; response: Response }): T {
  if (response.data !== undefined) return response.data;
  throw new Error('The API request failed (HTTP ' + response.response.status + ').');
}

export const siteApi = {
  isDemo: mock,
  async load(signal?: AbortSignal): Promise<SiteData> {
    return mock ? readSite() : result(await client.GET('/dashboard', { signal }));
  },
  async addCamera(fields: Pick<Camera, 'name' | 'zone' | 'modelId'>): Promise<Camera> {
    if (!mock) return result(await client.POST('/cameras', { body: fields }));
    const site = readSite();
    const nextId = Math.max(0, ...site.cameras.map(camera => Number(camera.id.split('-').at(-1)) || 0)) + 1;
    const camera: Camera = { ...fields, id: 'CAM-' + String(nextId).padStart(2, '0'), status: 'Offline', posterUrl: null };
    saveSite({ ...site, cameras: [...site.cameras, camera] });
    return camera;
  },
  async updateCamera(id: string, fields: Partial<Pick<Camera, 'status' | 'modelId'>>): Promise<Camera> {
    if (!mock) return result(await client.PATCH('/cameras/{id}', { params: { path: { id } }, body: fields }));
    const site = readSite();
    const previous = site.cameras.find(camera => camera.id === id);
    if (!previous) throw new Error('This camera could not be found.');
    const camera = { ...previous, ...fields };
    saveSite({ ...site, cameras: site.cameras.map(row => row.id === id ? camera : row) });
    return camera;
  },
  async updateIncident(id: string, status: Incident['status']): Promise<Incident> {
    if (!mock) return result(await client.PATCH('/incidents/{id}', { params: { path: { id } }, body: { status } }));
    const site = readSite();
    const previous = site.incidents.find(incident => incident.id === id);
    if (!previous) throw new Error('This incident could not be found.');
    const incident = { ...previous, status };
    saveSite({ ...site, incidents: site.incidents.map(row => row.id === id ? incident : row) });
    return incident;
  },
  async updateSettings(settings: Settings): Promise<Settings> {
    if (!mock) return result(await client.PUT('/settings', { body: settings }));
    saveSite({ ...readSite(), settings });
    return settings;
  },
};
