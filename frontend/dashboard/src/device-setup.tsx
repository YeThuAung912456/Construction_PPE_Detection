import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Dialog } from './components';
import type { DeviceDetails, DeviceSetup, PublishProtocol } from './types';

const protocolNames: Record<PublishProtocol, string> = {
  rtmp: 'RTMP / RTMPS', rtsp: 'RTSP / RTSPS Publish', srt: 'SRT Caller',
};

function requestID() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

export function DeviceCreateDialog({ protocols, save, close, busy, notice }: {
  protocols: PublishProtocol[];
  save: (details: DeviceDetails) => Promise<void>;
  close: () => void;
  busy: boolean;
  notice?: ReactNode;
}) {
  const [kind, setKind] = useState<DeviceDetails['kind']>('CCTV');
  const [id] = useState(requestID);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void save({
      name: String(fields.get('name')).trim(),
      customer: String(fields.get('customer')).trim(),
      group: String(fields.get('group')).trim(),
      kind,
      protocol: fields.get('protocol') as PublishProtocol,
      channels: kind === 'NVR' ? Number(fields.get('channels')) : 1,
      request_id: id,
    });
  }

  return <Dialog title="Add CCTV or NVR" close={close}>
    {protocols.length ? <form className="form" onSubmit={submit}>
      <label>Device type<select value={kind} onChange={event => setKind(event.target.value as DeviceDetails['kind'])}>
        <option>CCTV</option><option>NVR</option>
      </select></label>
      <label>{kind} name<input name="name" required maxLength={80} pattern=".*\S.*" /></label>
      <label>Customer<input name="customer" required maxLength={80} pattern=".*\S.*" /></label>
      <label>Group<input name="group" maxLength={80} placeholder="Main Gate" /></label>
      {kind === 'NVR' && <label>Channels<input name="channels" type="number" min={1} max={16} defaultValue={1} required /></label>}
      <label>Publish protocol<select name="protocol">
        {protocols.map(protocol => <option value={protocol} key={protocol}>{protocolNames[protocol]}</option>)}
      </select></label>
      <button className="button primary" disabled={busy}>Create {kind}</button>
    </form> : <p role="status">Set a camera-facing publish address on the SiteGuard server to enable device provisioning.</p>}
    {notice}
  </Dialog>;
}

export function DeviceSetupDialog({ setup, close }: { setup: DeviceSetup; close: () => void }) {
  const [selected, setSelected] = useState(0);
  const [copyStatus, setCopyStatus] = useState('');
  const addressField = useRef<HTMLInputElement>(null);
  const channel = setup.channels[selected];

  async function copy() {
    if (!channel.address || !addressField.current) return;
    const input = addressField.current;
    input.select();
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(channel.address);
        copied = true;
      } else {
        copied = document.execCommand('copy');
      }
    } catch {
      copied = false;
    }
    setCopyStatus(copied ? 'Address copied.' : 'Address selected. Press Ctrl+C to copy.');
  }

  return <Dialog title={setup.kind + ' setup'} close={close}>
    <div className="form">
      <label>Device Unit ID<input readOnly value={setup.device_unit_id} /></label>
      {setup.channels.length > 1 && <label>Channel<select value={selected} onChange={event => {
        setSelected(Number(event.target.value));
        setCopyStatus('');
      }}>{setup.channels.map((entry, index) => <option key={entry.stream_id} value={index}>{entry.name}</option>)}</select></label>}
      {setup.kind === 'NVR' && <label>Channel Unit ID<input readOnly value={channel.unit_id} /></label>}
      <p>{channel.protocol === 'rtmp' ? 'Select RTMP and paste the URL into Custom Address.' :
        channel.protocol === 'rtsp' ? 'Use the address in the device’s RTSP Publish settings.' :
          'Use SRT Caller mode with the address and Stream ID below.'} Set the video codec to H.264.</p>
      {channel.server && <label>Server<input readOnly value={channel.server + ':' + channel.port} /></label>}
      {channel.protocol === 'srt' ? <>
        <label>SRT Stream ID<input readOnly value={channel.stream_key ?? ''} /></label>
        <label>Media passphrase<input readOnly value={channel.media_passphrase ?? ''} /></label>
      </> : <label>Publish path and username<input readOnly value={channel.stream_id} /></label>}
      <label>Publisher password<input readOnly value={channel.publisher_password} /></label>
      {channel.address && <>
        <label>{channel.protocol === 'rtmp' ? 'Custom Address' : 'Publish address'}<input ref={addressField} readOnly value={channel.address}
          onFocus={event => event.currentTarget.select()} /></label>
        <button type="button" className="button" onClick={() => void copy()}>Copy address</button>
        {copyStatus && <span role="status">{copyStatus}</span>}
      </>}
      <button type="button" className="button primary" onClick={close}>Done</button>
    </div>
  </Dialog>;
}
