import type { components } from './generated';

export type Camera = components['schemas']['Camera'];
export type CameraDetails = Pick<Camera, 'name' | 'customer' | 'group'>;
export type CameraChange = Partial<CameraDetails & Pick<Camera, 'status' | 'modelId'>>;
export type UpdateNotice = { message: string; error?: boolean };
export type Incident = components['schemas']['Incident'];
export type Model = components['schemas']['Model'];
export type Settings = components['schemas']['Settings'];
export type PublishProtocol = 'rtmp' | 'rtsp' | 'srt';
export type DeviceDetails = CameraDetails & {
  request_id: string;
  kind: 'CCTV' | 'NVR';
  protocol: PublishProtocol;
  channels: number;
};
export type DeviceSetup = {
  device_unit_id: string;
  kind: DeviceDetails['kind'];
  channels: {
    name: string;
    number: number;
    unit_id: string;
    stream_id: string;
    publisher_password: string;
    protocol: PublishProtocol;
    server?: string;
    port?: string;
    address?: string;
    stream_key?: string;
    media_passphrase?: string;
  }[];
};
export type SiteData = components['schemas']['SiteData'] & { deviceProtocols?: PublishProtocol[] | null };
export type Period = 7 | 14 | 30;
