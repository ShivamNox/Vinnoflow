import React, { useEffect, useState } from 'react';
import Layout from '../components/Layout.jsx';

function localDateTimeValue(date) {
  const local = new Date(date);
  local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
  return local.toISOString().slice(0, 16);
}

function eventStatus(event) {
  if (event.status === 'calling') return { label: 'Calling', tone: 'calling' };
  if (event.status === 'completed') {
    if (event.alertStatus === 'text_only') return { label: 'Text sent; voice call failed', tone: 'done' };
    return { label: event.alertStatus === 'delivered' ? 'Alert sent' : 'Completed', tone: 'done' };
  }
  if (event.status === 'missed') return { label: 'Missed', tone: 'missed' };
  if (event.status === 'failed') return { label: 'Failed', tone: 'failed' };
  return { label: 'Scheduled', tone: 'scheduled' };
}

export default function Scheduler() {
  const [events, setEvents] = useState([]);
  const [readiness, setReadiness] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [message, setMessage] = useState(null);
  const [form, setForm] = useState({ title: '', startsAt: '', alertEnabled: false });

  async function request(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...options.headers },
    });
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || 'The request failed.');
    return data;
  }

  async function loadData() {
    setLoading(true);
    try {
      const eventData = await request('/api/scheduler/events');
      setEvents(eventData.events || []);
    } catch (error) {
      setMessage({ ok: false, text: error.message });
      setLoading(false);
      return;
    }
    try {
      setReadiness(await request('/api/scheduler/status'));
    } catch (error) {
      setReadiness(null);
      setMessage({ ok: false, text: error.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadData(); }, []);

  function resetForm() {
    setForm({ title: '', startsAt: '', alertEnabled: false });
    setEditingId(null);
  }

  async function saveEvent(event) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const body = { ...form, startsAt: new Date(form.startsAt).toISOString() };
      await request(
        editingId ? `/api/scheduler/events/${editingId}` : '/api/scheduler/events',
        { method: editingId ? 'PATCH' : 'POST', body: JSON.stringify(body) },
      );
      setMessage({ ok: true, text: editingId ? 'Event updated.' : 'Event scheduled.' });
      resetForm();
      await loadData();
    } catch (error) {
      setMessage({ ok: false, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  function editEvent(event) {
    setEditingId(event.eventId);
    setForm({
      title: event.title,
      startsAt: localDateTimeValue(event.startsAt),
      alertEnabled: Boolean(event.alertEnabled),
    });
    setMessage(null);
  }

  async function deleteEvent(eventId) {
    if (!window.confirm('Delete this scheduled event?')) return;
    try {
      await request(`/api/scheduler/events/${eventId}`, { method: 'DELETE' });
      setEvents(current => current.filter(event => event.eventId !== eventId));
      setMessage({ ok: true, text: 'Event deleted.' });
    } catch (error) {
      setMessage({ ok: false, text: error.message });
    }
  }

  async function testAlert() {
    setTesting(true);
    setMessage({ ok: true, text: 'Starting the Telegram call. They need to answer to hear the test alert.' });
    try {
      const result = await request('/api/scheduler/test-alert', {
        method: 'POST',
        body: JSON.stringify({ title: form.title }),
      });
      setMessage({ ok: true, text: result.message });
    } catch (error) {
      setMessage({ ok: false, text: error.message });
    } finally {
      setTesting(false);
    }
  }

  const minDateTime = localDateTimeValue(Math.ceil((Date.now() + 10_000) / 60_000) * 60_000);
  const voiceReady = Boolean(readiness?.ready && readiness?.voiceSidecarConfigured);

  return (
    <Layout activeNav="/scheduler">
      <div className="ph scheduler-page-header">
        <div>
          <div className="pt">Event scheduler</div>
          <div className="ps">Create one-time reminders and get an optional Telegram voice call at the scheduled time.</div>
        </div>
        <button className="btn bp" type="button" onClick={testAlert} disabled={!readiness?.ready || testing}>
          <i className={`fas ${testing ? 'fa-spinner fa-spin' : 'fa-phone-volume'}`} />
          {testing ? 'Testing call…' : 'Test voice alert'}
        </button>
      </div>

      <div className={`scheduler-call-status${voiceReady ? ' ready' : ''}`} role="status">
        <i className={`fas ${voiceReady ? 'fa-circle-check' : 'fa-triangle-exclamation'}`} />
        <div>
          <strong>
            {voiceReady
              ? 'Telegram voice alerts are ready'
              : readiness?.ready && !readiness?.voiceSidecarConfigured
                ? 'Telegram text alerts are ready; voice setup needs configuration'
                : 'Telegram voice alerts need setup'}
          </strong>
          <p>
            {readiness?.ready && !readiness?.voiceSidecarConfigured
              ? `${readiness.voiceSidecarError || 'Check the connected Telegram account settings.'} Voice calls reuse the connected account; no separate Telegram session is needed.`
              : readiness?.ready
              ? 'Calls reuse this connected Telegram login and its API credentials; no separate login or session is needed. Run npm run build to install the voice runtime. Calls go to OWNER_ID, and the recipient must be able to receive and answer calls.'
              : readiness?.selfCall
                ? 'OWNER_ID points to the connected Telegram account. Set it to a different user ID or a phone number saved in that account’s contacts; bots and self-calls are unsupported.'
                : readiness?.recipientError || 'Connect a personal Telegram user account and set OWNER_ID to another user ID or a phone number saved in its contacts.'}
          </p>
          <p>Natural voice uses Microsoft’s online neural TTS; only the reminder phrase is sent for speech generation, and internet access is required.</p>
        </div>
      </div>

      {message && (
        <div className={`scheduler-message${message.ok ? ' success' : ' error'}`} role="status">
          <i className={`fas ${message.ok ? 'fa-circle-check' : 'fa-circle-exclamation'}`} />
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Dismiss message">
            <i className="fas fa-times" />
          </button>
        </div>
      )}

      <section className="scheduler-panel">
        <div className="scheduler-panel-heading">
          <div className="scheduler-panel-icon"><i className="fas fa-calendar-plus" /></div>
          <div>
            <h2>{editingId ? 'Edit event' : 'Schedule an event'}</h2>
            <p>Times use your device’s local time zone.</p>
          </div>
        </div>
        <form className="scheduler-form" onSubmit={saveEvent}>
          <label>
            <span>Event name</span>
            <input
              value={form.title}
              onChange={event => setForm(current => ({ ...current, title: event.target.value }))}
              maxLength={120}
              placeholder="e.g. Team meeting"
              required
            />
          </label>
          <label>
            <span>Date and time</span>
            <input
              type="datetime-local"
              value={form.startsAt}
              min={minDateTime}
              onChange={event => setForm(current => ({ ...current, startsAt: event.target.value }))}
              required
            />
          </label>
          <label className={`scheduler-alert-toggle${readiness?.ready || form.alertEnabled ? '' : ' unavailable'}`}>
            <input
              type="checkbox"
              checked={form.alertEnabled}
              disabled={!readiness?.ready && !form.alertEnabled}
              onChange={event => setForm(current => ({ ...current, alertEnabled: event.target.checked }))}
            />
            <span className="scheduler-toggle-mark"><i className="fas fa-check" /></span>
            <span className="scheduler-alert-copy">
              <strong>Telegram voice call</strong>
              <small>Speak “It is time for [event name]” at the event time.</small>
            </span>
            <i className="fas fa-phone scheduler-alert-icon" />
          </label>
          <div className="scheduler-form-actions">
            {editingId && <button className="btn" type="button" onClick={resetForm}>Cancel</button>}
            <button className="btn bp" type="submit" disabled={saving}>
              <i className={`fas ${saving ? 'fa-spinner fa-spin' : 'fa-calendar-check'}`} />
              {saving ? 'Saving…' : editingId ? 'Save changes' : 'Add event'}
            </button>
          </div>
        </form>
      </section>

      <section className="scheduler-events-section">
        <div className="scheduler-list-heading">
          <div>
            <h2>Your events</h2>
            <p>Upcoming reminders and recent alert results</p>
          </div>
          <span className="scheduler-count">{events.length}</span>
        </div>
        {loading ? (
          <div className="es"><i className="fas fa-spinner fa-spin" />Loading events…</div>
        ) : events.length ? (
          <div className="scheduler-event-list">
            {events.map(event => {
              const status = eventStatus(event);
              return (
                <article className="scheduler-event" key={event.eventId}>
                  <div className="scheduler-event-date">
                    <i className="far fa-calendar" />
                    <time dateTime={new Date(event.startsAt).toISOString()}>
                      {new Date(event.startsAt).toLocaleString(undefined, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </time>
                  </div>
                  <div className="scheduler-event-main">
                    <h3>{event.title}</h3>
                    <div className="scheduler-event-meta">
                      <span className={`scheduler-status ${status.tone}`}>{status.label}</span>
                      {event.alertEnabled && (
                        <span className="scheduler-alert-meta"><i className="fas fa-phone" /> Voice alert</span>
                      )}
                    </div>
                    {event.alertError && <p className="scheduler-event-error">{event.alertError}</p>}
                  </div>
                  {event.status === 'scheduled' && (
                    <div className="scheduler-event-actions">
                      <button type="button" className="scheduler-icon-button" onClick={() => editEvent(event)} aria-label={`Edit ${event.title}`}>
                        <i className="fas fa-pen" />
                      </button>
                      <button type="button" className="scheduler-icon-button danger" onClick={() => deleteEvent(event.eventId)} aria-label={`Delete ${event.title}`}>
                        <i className="fas fa-trash" />
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <div className="scheduler-empty">
            <span><i className="far fa-calendar-check" /></span>
            <h3>No events yet</h3>
            <p>Add a date and time above to create your first reminder.</p>
          </div>
        )}
      </section>
    </Layout>
  );
}
