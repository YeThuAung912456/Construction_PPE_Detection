import { useEffect, useState } from 'react';
import { accessApi, SessionExpired } from './api';
import type { DetectionPreview } from './api';
import type { Camera } from './types';

const zoneFields = [
  ['left', 'Left'], ['top', 'Top'], ['width', 'Width'], ['height', 'Height'],
] as const;
const defaultZone = { enabled: false, left: 20, top: 25, width: 60, height: 55 };

function loadZone(key: string): typeof defaultZone {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value?.enabled !== 'boolean' || zoneFields.some(([field]) =>
      !Number.isFinite(value[field]) || value[field] < 0 || value[field] > 100)) return defaultZone;
    return value;
  } catch {
    return defaultZone;
  }
}

export function OverlayPage({ cameras, username, timezone, expire }: {
  cameras: Camera[]; username: string; timezone: string; expire: () => void;
}) {
  const [selected, setSelected] = useState('');
  const camera = cameras.find(entry => entry.id === selected) ?? cameras[0];
  if (!camera) return <p className="empty">No cameras available.</p>;
  const zoneKey = `siteguard:overlay-zone:${username}:${camera.id}`;
  return <>
    <div className="actions">
      <label>Camera <select value={camera.id} onChange={event => setSelected(event.target.value)}>
        {cameras.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select></label>
    </div>
    <CameraOverlay key={zoneKey} camera={camera} zoneKey={zoneKey} timezone={timezone} expire={expire} />
  </>;
}

function CameraOverlay({ camera, zoneKey, timezone, expire }: {
  camera: Camera; zoneKey: string; timezone: string; expire: () => void;
}) {
  const [frame, setFrame] = useState<DetectionPreview>();
  const [error, setError] = useState('');
  const [showBoxes, setShowBoxes] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [zone, setZone] = useState(() => loadZone(zoneKey));

  useEffect(() => {
    try {
      localStorage.setItem(zoneKey, JSON.stringify(zone));
    } catch (error) {
      console.warn('Detection Overlay: Safe Zone could not be saved', error);
    }
  }, [zoneKey, zone]);

  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await accessApi.detectionPreview(camera.id);
        if (active) { setFrame(next); setError(''); }
      } catch (error) {
        if (!active) return;
        if (error instanceof SessionExpired) expire();
        else {
          setFrame(undefined);
          setError('Could not load the detection preview.');
        }
      } finally {
        if (active) timer = setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [camera.id, expire]);

  return <div className="detection-layout">
    <section className="panel" aria-label="Detection preview">
      {frame ? <>
        <div className="detection-preview">
          <img src={`data:image/jpeg;base64,${frame.jpeg}`} alt={camera.name} width={frame.width} height={frame.height} />
          {zone.enabled && <div className="detection-zone"
            style={{ left: zone.left + '%', top: zone.top + '%',
              width: Math.min(zone.width, 100 - zone.left) + '%', height: Math.min(zone.height, 100 - zone.top) + '%' }}>
            <span>Safe Zone</span>
          </div>}
          {showBoxes && frame.objects?.map((box, i) => <div key={'object-' + i} className="detection-box"
            style={{ left: (box.x ?? 0) / frame.width * 100 + '%', top: (box.y ?? 0) / frame.height * 100 + '%',
              width: box.width / frame.width * 100 + '%', height: box.height / frame.height * 100 + '%' }}>
            {showLabels && <span>{box.label}{box.track_id ? ' #' + box.track_id : ''}</span>}
          </div>)}
          {showBoxes && frame.people.map((person, index) => {
            const missing = [!person.hardHat && 'hard hat', !person.safetyVest && 'vest'].filter(Boolean);
            return <div key={index} className={missing.length ? 'detection-box detection-missing' : 'detection-box'}
              style={{ left: person.x / frame.width * 100 + '%', top: person.y / frame.height * 100 + '%',
                width: person.width / frame.width * 100 + '%', height: person.height / frame.height * 100 + '%' }}>
              {showLabels && <span>{person.trackId ? '#' + person.trackId + ' · ' : ''}
                {missing.length ? 'Missing ' + missing.join(' and ') : 'PPE compliant'}</span>}
            </div>;
          })}
        </div>
        <time className="detection-time" dateTime={frame.capturedAt}>{new Intl.DateTimeFormat('en-GB', {
          dateStyle: 'medium', timeStyle: 'medium', timeZone: timezone,
        }).format(new Date(frame.capturedAt))}</time>
      </> : <p className="empty" role={error ? 'alert' : 'status'}>{error || 'Waiting for a detection frame.'}</p>}
    </section>
    <section className="panel" aria-label="Overlay settings">
      <div className="panel-head"><h2>Overlay settings</h2></div>
      <div className="form">
        <label className="check"><input type="checkbox" checked={showBoxes} onChange={event => setShowBoxes(event.target.checked)} /> Detection boxes</label>
        <label className="check"><input type="checkbox" checked={showLabels} disabled={!showBoxes} onChange={event => setShowLabels(event.target.checked)} /> Detection labels</label>
        <label className="check"><input type="checkbox" checked={zone.enabled} onChange={event =>
          setZone({ ...zone, enabled: event.target.checked })} /> Safe Zone</label>
        {zone.enabled && zoneFields.map(([field, label]) =>
          <label key={field}>{label} <input type="range" min="0" max="100" value={zone[field]}
            onChange={event => setZone({ ...zone, [field]: event.target.valueAsNumber })} /></label>,
        )}
      </div>
    </section>
  </div>;
}
