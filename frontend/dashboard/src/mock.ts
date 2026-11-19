import type { Camera, Incident, Model, SiteData } from './types';

const photos = ['north-gate.jpg', 'tower-a.webp', 'loading-bay.jpg'].map(file => import.meta.env.BASE_URL + 'feed/' + file);

const locations = [
  ['North Gate', 'Site Entrance'], ['Tower A', 'Level 03'], ['Loading Bay', 'Logistics Zone'],
  ['South Perimeter', 'Site Boundary'], ['West Gate', 'Site Entrance'], ['Tower B', 'Level 02'],
  ['Scaffold Deck', 'Tower A'], ['Material Yard', 'Logistics Zone'], ['Crane Pad', 'Heavy Equipment'],
  ['East Corridor', 'Site Boundary'], ['Concrete Station', 'Logistics Zone'], ['Level 04', 'Tower B'],
];
const cameras: Camera[] = locations.map(([name, zone], index) => ({
  id: 'CAM-' + String(index + 1).padStart(2, '0'),
  name, zone, status: index === 11 ? 'Offline' : 'Online',
  posterUrl: photos[index % photos.length], modelId: index === 11 ? null : 'ppe-v4',
}));

const detections: [string, string, number, Incident['severity'], Incident['status'], string][] = [
  ['INC-1042', 'Missing hard hat', 1, 'High', 'Open', '2026-11-19T10:42:00+06:30'],
  ['INC-1041', 'Missing safety vest', 0, 'Medium', 'Open', '2026-11-19T10:18:00+06:30'],
  ['INC-1040', 'Missing hard hat', 2, 'High', 'Resolved', '2026-11-19T09:56:00+06:30'],
  ['INC-1039', 'Missing safety gloves', 3, 'Low', 'Resolved', '2026-11-19T09:32:00+06:30'],
  ['INC-1038', 'Missing safety vest', 4, 'Medium', 'Resolved', '2026-11-19T08:48:00+06:30'],
  ['INC-1037', 'Missing hard hat', 5, 'High', 'Open', '2026-11-19T08:17:00+06:30'],
];
const incidents: Incident[] = detections.map(([id, violation, index, severity, status, occurredAt]) => ({
  id, violation, cameraId: cameras[index].id, severity, status, occurredAt,
}));

const models: Model[] = [
  { id: 'ppe-v4', name: 'PPE Detection', version: '4.2.1', status: 'Production', classes: ['Hard hat', 'Safety vest', 'Safety gloves'], precision: 96.8 },
  { id: 'ppe-v3', name: 'PPE Detection', version: '3.9.0', status: 'Available', classes: ['Hard hat', 'Safety vest'], precision: 93.4 },
];

const scores = [85, 89, 87, 92, 90, 94, 93, 94, 92, 95, 91, 94, 90, 92, 94, 89, 93, 92, 94, 93, 92, 96, 89, 92, 90, 95, 94, 97, 94, 94.2];

export const initialData: SiteData = {
  cameras, incidents, models,
  observedAt: '2026-11-19T10:45:00+06:30',
  history: scores.map((compliance, index) => ({
    date: new Date(Date.UTC(2026, 9, 21 + index)).toISOString().slice(0, 10),
    compliance, violations: index === 29 ? 18 : 12 + (index * 7 % 17),
    workers: index === 29 ? 248 : 173 + (index * 23 % 83),
  })),
  settings: { siteName: 'Riverside Development', timezone: 'Asia/Yangon', emailAlerts: true, offlineAlerts: true },
};
