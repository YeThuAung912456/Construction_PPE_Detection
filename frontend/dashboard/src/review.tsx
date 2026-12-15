import { ImageOff, Search } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Badge, Dialog } from './components';
import type { Incident, SiteData } from './types';

export function ReviewControls({ query, status, onQuery, onStatus }: {
  query: string; status: string; onQuery: (value: string) => void; onStatus: (value: string) => void;
}) {
  return <div className="review-controls" role="group" aria-label="Review filters">
    <label className="search"><Search size={17} aria-hidden="true" />
      <input type="search" value={query} onChange={event => onQuery(event.target.value)}
        placeholder="Search events" aria-label="Search events" />
    </label>
    <select aria-label="Filter by status" value={status} onChange={event => onStatus(event.target.value)}>
      <option value="">All statuses</option><option>Open</option><option>Resolved</option>
    </select>
  </div>;
}

function Snapshot({ event, thumbnail = false }: { event: Incident; thumbnail?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (!event.imageUrl || failed) {
    return <span className="review-no-image"><ImageOff size={20} aria-hidden="true" /> Snapshot unavailable</span>;
  }
  return <img src={event.imageUrl} alt={thumbnail ? '' : 'Annotated snapshot for ' + event.violation}
    loading={thumbnail ? 'lazy' : 'eager'} onError={() => {
      console.warn('Review snapshot load failed', { eventId: event.id });
      setFailed(true);
    }} />;
}

export function ReviewPage({ data, query, status, update, busy, notice }: {
  data: SiteData; query: string; status: string; update: (event: Incident) => void; busy: boolean; notice?: ReactNode;
}) {
  const [selectedId, setSelectedId] = useState('');
  const cameraById = new Map(data.cameras.map(camera => [camera.id, camera]));
  const cameraName = (event: Incident) => cameraById.get(event.cameraId)?.name ?? 'Camera unavailable';
  const selectedEvent = data.incidents.find(event => event.id === selectedId);
  const selectedCamera = selectedEvent && cameraById.get(selectedEvent.cameraId);
  const dateFormat = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: data.settings.timezone,
  });
  const dayFormat = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'full', timeZone: data.settings.timezone,
  });
  const term = query.trim().toLowerCase();
  const rows = data.incidents.filter(event => {
    const camera = cameraById.get(event.cameraId);
    return (!status || event.status === status)
      && [event.violation, camera?.name, event.id, camera?.customer, camera?.group]
        .join(' ').toLowerCase().includes(term);
  });
  const days = new Map<string, Incident[]>();
  for (const event of rows) {
    const date = dayFormat.format(new Date(event.occurredAt));
    const day = days.get(date);
    if (day) day.push(event);
    else days.set(date, [event]);
  }

  return <section aria-label="Review">
    {days.size ? Array.from(days, ([date, events]) => <section className="review-day" key={date}>
      <h2>{date}</h2>
      <ul className="review-gallery">{events.map(event => <li key={event.id}>
        <button type="button" className="review-card" onClick={() => setSelectedId(event.id)}>
          <span className="review-thumb"><Snapshot event={event} thumbnail /></span>
          <span className="review-card-info">
            <strong>{event.violation}</strong>
            <span>{cameraName(event)}</span>
            <time dateTime={event.occurredAt}>{dateFormat.format(new Date(event.occurredAt))}</time>
          </span>
        </button>
      </li>)}</ul>
    </section>) : <p className="panel empty" role="status">No matching events.</p>}
    {selectedEvent && <Dialog title={selectedEvent.violation} close={() => setSelectedId('')}
      closeOnBackdrop className="review-dialog">
      <div className="review-detail">
        <div className="review-evidence">
          <Snapshot key={selectedEvent.id} event={selectedEvent} />
        </div>
        <section className="review-detail-info" aria-label="Event details">
          <dl className="review-summary">
            <div><dt>Status</dt><dd><Badge value={selectedEvent.status} /></dd></div>
            <div><dt>Severity</dt><dd><Badge value={selectedEvent.severity} /></dd></div>
          </dl>
          <dl className="review-metadata">
            <div className="review-full-row"><dt>Detected</dt><dd><time dateTime={selectedEvent.occurredAt}>
              {dateFormat.format(new Date(selectedEvent.occurredAt))}
            </time></dd></div>
            <div><dt>Camera</dt><dd>{cameraName(selectedEvent)}</dd></div>
            {selectedCamera?.customer && <div><dt>Customer</dt><dd>{selectedCamera.customer}</dd></div>}
            {selectedCamera?.group && <div><dt>Group</dt><dd>{selectedCamera.group}</dd></div>}
            <div className="review-full-row"><dt>Event ID</dt><dd><code>{selectedEvent.id}</code></dd></div>
          </dl>
          <div className="review-detail-actions">
            <button type="button" className="button" disabled={busy} onClick={() => update(selectedEvent)}>
              {selectedEvent.status === 'Open' ? 'Resolve' : 'Reopen'}
            </button>
          </div>
        </section>
      </div>
      {notice}
    </Dialog>}
    {!selectedEvent && notice}
  </section>;
}
