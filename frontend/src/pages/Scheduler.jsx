import React, { useEffect, useMemo, useState } from 'react';
import Layout from '../components/Layout.jsx';

function localDateTimeValue(value) {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function dateKey(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateFromKey(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function calendarDays(month) {
  const firstDay = new Date(month.getFullYear(), month.getMonth(), 1);
  firstDay.setDate(firstDay.getDate() - firstDay.getDay());
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(firstDay);
    date.setDate(firstDay.getDate() + index);
    return date;
  });
}

function defaultEventTime(value) {
  const now = new Date();
  const selected = dateFromKey(value);
  const today = dateFromKey(dateKey(now));
  const date = selected < today ? today : selected;
  date.setHours(9, 0, 0, 0);
  if (date.getTime() < now.getTime() + 10_000) {
    date.setTime(Math.ceil((now.getTime() + 10_000) / 60_000) * 60_000);
  }
  return localDateTimeValue(date);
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
  const today = dateKey(new Date());
  const [events, setEvents] = useState([]);
  const [readiness, setReadiness] = useState(null);
  const [ownerConfigured, setOwnerConfigured] = useState(null);
  const [ownerIdInput, setOwnerIdInput] = useState('');
  const [ownerSaving, setOwnerSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(today);
  const [activeMonth, setActiveMonth] = useState(() => new Date());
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
      const [eventData, ownerData] = await Promise.all([
        request('/api/scheduler/events'),
        request('/api/scheduler/owner-id'),
      ]);
      setEvents(eventData.events || []);
      setOwnerConfigured(Boolean(ownerData.configured));
      try {
        setReadiness(await request('/api/scheduler/status'));
      } catch (error) {
        setReadiness(null);
        setMessage({ ok: false, text: error.message });
      }
    } catch (error) {
      setMessage({ ok: false, text: error.message });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadData(); }, []);

  const days = useMemo(() => calendarDays(activeMonth), [activeMonth]);
  const eventsByDate = useMemo(() => {
    const groups = new Map();
    for (const event of events) {
      const key = dateKey(event.startsAt);
      groups.set(key, [...(groups.get(key) || []), event]);
    }
    for (const dayEvents of groups.values()) {
      dayEvents.sort((left, right) => new Date(left.startsAt) - new Date(right.startsAt));
    }
    return groups;
  }, [events]);
  const selectedEvents = eventsByDate.get(selectedDate) || [];
  const selectedDateValue = dateFromKey(selectedDate);

  function resetForm() {
    setForm({ title: '', startsAt: '', alertEnabled: false });
    setEditingId(null);
    setFormOpen(false);
  }

  function createEvent() {
    const date = selectedDateValue < dateFromKey(today) ? today : selectedDate;
    setEditingId(null);
    setForm({ title: '', startsAt: defaultEventTime(date), alertEnabled: false });
    setMessage(null);
    setFormOpen(true);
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
      const savedDate = dateKey(body.startsAt);
      setSelectedDate(savedDate);
      setActiveMonth(new Date(`${savedDate}T12:00:00`));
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
    setFormOpen(true);
  }

  async function deleteEvent(event) {
    if (!window.confirm(`Delete “${event.title}” from ${new Date(event.startsAt).toLocaleDateString()}?`)) return;
    setDeletingId(event.eventId);
    try {
      await request(`/api/scheduler/events/${event.eventId}`, { method: 'DELETE' });
      setEvents(current => current.filter(item => item.eventId !== event.eventId));
      setMessage({ ok: true, text: 'Event deleted.' });
    } catch (error) {
      setMessage({ ok: false, text: error.message });
    } finally {
      setDeletingId(null);
    }
  }

  async function testAlert() {
    setTesting(true);
    setMessage({ ok: true, text: 'Starting the Telegram call. The recipient needs to answer to hear the test alert.' });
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

  async function saveOwnerId(event) {
    event.preventDefault();
    setOwnerSaving(true);
    setMessage(null);
    try {
      await request('/api/scheduler/owner-id', {
        method: 'POST',
        body: JSON.stringify({ ownerId: ownerIdInput }),
      });
      setOwnerConfigured(true);
      setOwnerIdInput('');
      setMessage({ ok: true, text: 'Global Telegram alert recipient saved to the server environment.' });
      await loadData();
    } catch (error) {
      setMessage({ ok: false, text: error.message });
    } finally {
      setOwnerSaving(false);
    }
  }

  function changeMonth(offset) {
    setActiveMonth(current => new Date(current.getFullYear(), current.getMonth() + offset, 1));
  }

  function goToToday() {
    setSelectedDate(today);
    setActiveMonth(new Date());
  }

  const voiceConfigured = Boolean(ownerConfigured && readiness?.ready && readiness?.voiceSidecarConfigured);
  const minDateTime = localDateTimeValue(Math.ceil((Date.now() + 10_000) / 60_000) * 60_000);
  const formDateIsPast = form.startsAt && new Date(form.startsAt).getTime() <= Date.now();

  return (
    <Layout activeNav="/scheduler">
      <div className="ph scheduler-page-header">
        <div>
          <div className="pt">Event scheduler</div>
          <div className="ps">Plan events by date and manage reminders from one calendar.</div>
        </div>
        <button className="btn bp" type="button" onClick={createEvent}>
          <i className="fas fa-plus" /> New event
        </button>
      </div>

      {!loading && (
        <div className={`scheduler-call-status${voiceConfigured ? ' ready' : ''}`} role="status">
          <i className={`fas ${ownerConfigured && voiceConfigured ? 'fa-circle-check' : 'fa-triangle-exclamation'}`} />
          <div>
            <strong>
              {!ownerConfigured
                ? 'Set one global Telegram alert recipient'
                : voiceConfigured
                  ? 'Telegram voice calls are available'
                  : readiness?.connected
                    ? 'Telegram calls need setup'
                    : 'Connect a Telegram user account to enable voice alerts'}
            </strong>
            <p>
              {!ownerConfigured
                ? 'Configure the recipient once below. The same account is used for every scheduled and test alert.'
                : voiceConfigured
                  ? 'All event alerts and test calls use this global Telegram recipient.'
                  : readiness?.voiceSidecarError || readiness?.recipientError || 'Connect your personal Telegram account and install the voice runtime with npm run build.'}
            </p>
            <p>Natural voice uses Microsoft’s online neural TTS; only the reminder phrase is sent for speech generation, and internet access is required.</p>
          </div>
        </div>
      )}

      {message && (
        <div className={`scheduler-message${message.ok ? ' success' : ' error'}`} role="status">
          <i className={`fas ${message.ok ? 'fa-circle-check' : 'fa-circle-exclamation'}`} />
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Dismiss message">
            <i className="fas fa-times" />
          </button>
        </div>
      )}

      {!loading && !ownerConfigured && (
        <section className="scheduler-owner-setup">
          <div className="scheduler-owner-setup-icon"><i className="fas fa-user-shield" /></div>
          <div className="scheduler-owner-setup-copy">
            <h2>Telegram alert recipient</h2>
            <p>Set this once for all events. It will be saved as <code>OWNER_ID</code> in the server’s <code>.env</code> file.</p>
            <form onSubmit={saveOwnerId}>
              <input
                value={ownerIdInput}
                onChange={event => setOwnerIdInput(event.target.value)}
                placeholder="Telegram user ID or saved contact phone"
                autoComplete="off"
                required
              />
              <button className="btn bp" type="submit" disabled={ownerSaving}>
                <i className={`fas ${ownerSaving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'}`} />
                {ownerSaving ? 'Saving…' : 'Save recipient'}
              </button>
            </form>
            <small>Use a different personal Telegram user than the connected calling account. Phone numbers must be saved in its contacts.</small>
          </div>
        </section>
      )}

      {!loading && ownerConfigured && (
        <div className="scheduler-owner-configured">
          <i className="fas fa-circle-check" />
          <span>One global Telegram recipient is configured and will be used for every event alert.</span>
        </div>
      )}

      <section className="scheduler-calendar">
        <div className="scheduler-calendar-toolbar">
          <div className="scheduler-month-navigation">
            <button type="button" className="scheduler-icon-button" onClick={() => changeMonth(-1)} aria-label="Previous month">
              <i className="fas fa-chevron-left" />
            </button>
            <button type="button" className="scheduler-icon-button" onClick={() => changeMonth(1)} aria-label="Next month">
              <i className="fas fa-chevron-right" />
            </button>
            <h2>{activeMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
          </div>
          <button type="button" className="btn bs scheduler-today-button" onClick={goToToday}>Today</button>
        </div>
        <div className="scheduler-calendar-grid">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
            <div className="scheduler-weekday" key={day}>{day}</div>
          ))}
          {days.map(day => {
            const key = dateKey(day);
            const dayEvents = eventsByDate.get(key) || [];
            return (
              <button
                type="button"
                key={key}
                className={[
                  'scheduler-day',
                  day.getMonth() !== activeMonth.getMonth() ? 'outside-month' : '',
                  key === selectedDate ? 'selected' : '',
                  key === today ? 'today' : '',
                  dayEvents.length ? 'has-events' : '',
                ].filter(Boolean).join(' ')}
                onClick={() => {
                  setSelectedDate(key);
                  if (day.getMonth() !== activeMonth.getMonth()) setActiveMonth(new Date(day.getFullYear(), day.getMonth(), 1));
                }}
                aria-label={`${day.toLocaleDateString(undefined, { dateStyle: 'full' })}, ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
                aria-pressed={key === selectedDate}
              >
                <span className="scheduler-day-number">{day.getDate()}</span>
                <span className="scheduler-day-events">
                  {dayEvents.slice(0, 2).map(event => (
                    <span className={`scheduler-calendar-event ${event.status === 'scheduled' ? '' : 'past'}`} key={event.eventId}>
                      {new Date(event.startsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} {event.title}
                    </span>
                  ))}
                  {dayEvents.length > 2 && <span className="scheduler-more-events">+{dayEvents.length - 2} more</span>}
                </span>
                {dayEvents.length > 0 && <span className="scheduler-day-dot" />}
              </button>
            );
          })}
        </div>
      </section>

      <section className="scheduler-day-agenda">
        <div className="scheduler-agenda-heading">
          <div>
            <h2>{selectedDateValue.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</h2>
            <p>{selectedEvents.length ? `${selectedEvents.length} event${selectedEvents.length === 1 ? '' : 's'} on this day` : 'No events scheduled for this day'}</p>
          </div>
          <button type="button" className="btn bs" onClick={createEvent}>
            <i className="fas fa-plus" /> Add event
          </button>
        </div>

        {loading ? (
          <div className="scheduler-loading"><i className="fas fa-spinner fa-spin" /> Loading events…</div>
        ) : selectedEvents.length ? (
          <div className="scheduler-event-list">
            {selectedEvents.map(event => {
              const status = eventStatus(event);
              const canManage = event.status !== 'calling';
              return (
                <article className={`scheduler-event${event.status !== 'scheduled' ? ' is-past' : ''}`} key={event.eventId}>
                  <div className="scheduler-event-time">
                    <strong>{new Date(event.startsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</strong>
                    <span>{event.alertEnabled ? 'Reminder' : 'Event'}</span>
                  </div>
                  <div className="scheduler-event-main">
                    <h3>{event.title}</h3>
                    <div className="scheduler-event-meta">
                      <span className={`scheduler-status ${status.tone}`}>{status.label}</span>
                      {event.alertEnabled && <span className="scheduler-alert-meta"><i className="fas fa-phone" /> Voice alert</span>}
                    </div>
                    {event.alertError && <p className="scheduler-event-error">{event.alertError}</p>}
                  </div>
                  {canManage && (
                    <div className="scheduler-event-actions">
                      <button type="button" className="scheduler-icon-button" onClick={() => editEvent(event)} aria-label={`Edit ${event.title}`}>
                        <i className="fas fa-pen" />
                      </button>
                      <button type="button" className="scheduler-icon-button danger" disabled={deletingId === event.eventId} onClick={() => deleteEvent(event)} aria-label={`Delete ${event.title}`}>
                        <i className={`fas ${deletingId === event.eventId ? 'fa-spinner fa-spin' : 'fa-trash'}`} />
                      </button>
                    </div>
                  )}
                  {!canManage && <span className="scheduler-live-call">Call in progress</span>}
                </article>
              );
            })}
          </div>
        ) : (
          <div className="scheduler-empty">
            <span><i className="far fa-calendar-check" /></span>
            <h3>Your day is clear</h3>
            <p>Add an event to this date or choose another day on the calendar.</p>
          </div>
        )}
      </section>

      {formOpen && (
        <div className="scheduler-modal-backdrop" onMouseDown={event => event.target === event.currentTarget && !saving && resetForm()}>
          <section className="scheduler-editor" role="dialog" aria-modal="true" aria-labelledby="scheduler-editor-title">
            <div className="scheduler-editor-heading">
              <div>
                <h2 id="scheduler-editor-title">{editingId ? 'Edit event' : 'New event'}</h2>
                <p>Times use your device’s local time zone.</p>
              </div>
              <button type="button" className="scheduler-icon-button" onClick={resetForm} aria-label="Close event editor">
                <i className="fas fa-times" />
              </button>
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
                  min={editingId ? undefined : minDateTime}
                  onChange={event => setForm(current => ({ ...current, startsAt: event.target.value }))}
                  required
                />
              </label>
              <label className={`scheduler-alert-toggle${voiceConfigured ? '' : ' unavailable'}`}>
                <input
                  type="checkbox"
                  checked={form.alertEnabled}
                  disabled={!voiceConfigured || (Boolean(formDateIsPast) && !form.alertEnabled)}
                  onChange={event => setForm(current => ({ ...current, alertEnabled: event.target.checked }))}
                />
                <span className="scheduler-toggle-mark"><i className="fas fa-check" /></span>
                <span className="scheduler-alert-copy">
                  <strong>Telegram voice call</strong>
                  <small>{formDateIsPast ? 'Voice alerts can only be enabled for future events.' : 'Send the reminder text and call the global recipient at event time.'}</small>
                </span>
                <i className="fas fa-phone scheduler-alert-icon" />
              </label>
              <div className="scheduler-editor-actions">
                <button className="btn bs" type="button" onClick={testAlert} disabled={!voiceConfigured || testing}>
                  <i className={`fas ${testing ? 'fa-spinner fa-spin' : 'fa-phone-volume'}`} />
                  {testing ? 'Testing…' : 'Test alert'}
                </button>
                <span className="scheduler-editor-spacer" />
                <button className="btn bs" type="button" onClick={resetForm}>Cancel</button>
                <button className="btn bp" type="submit" disabled={saving}>
                  <i className={`fas ${saving ? 'fa-spinner fa-spin' : 'fa-calendar-check'}`} />
                  {saving ? 'Saving…' : editingId ? 'Save changes' : 'Add event'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </Layout>
  );
}
