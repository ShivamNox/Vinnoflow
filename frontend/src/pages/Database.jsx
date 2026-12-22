import React, { useEffect, useState } from 'react';
import Layout from '../components/Layout.jsx';

export default function Database() {
  const [uri, setUri] = useState('');
  const [connected, setConnected] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const refreshStatus = async () => {
    const response = await fetch('/profile/database-status', { credentials: 'include' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load database status');
    setConnected(data.connected);
    setConfigured(data.configured);
  };

  useEffect(() => {
    refreshStatus()
      .catch(requestError => setError(requestError.message))
      .finally(() => setLoading(false));
  }, []);

  const connect = async event => {
    event.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const response = await fetch('/setup/connect-db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ uri: uri.trim() }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || 'Could not connect to MongoDB');
      setConnected(true);
      setConfigured(true);
      setUri('');
      setSuccess('MongoDB connected. Local feature data has been copied to MongoDB.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Layout>
      <div className="ph">
        <div>
          <div className="pt"><i className="fas fa-database" style={{ marginRight:10, color:'var(--pri)' }} />Database</div>
          <div className="ps">Connect MongoDB whenever you are ready.</div>
        </div>
      </div>

      <section style={{ maxWidth:680, background:'var(--surf)', border:'1px solid var(--brd)', borderRadius:'var(--radius-lg)', padding:24 }}>
        {loading ? (
          <div className="database-status-loading" role="status">
            <i className="fas fa-spinner fa-spin" />
            <span>Checking database connection…</span>
          </div>
        ) : (
          <>
            <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:12 }}>
              <i className={`fas ${connected ? 'fa-circle-check' : configured ? 'fa-triangle-exclamation' : 'fa-hard-drive'}`} style={{ color:connected ? 'var(--green)' : configured ? 'var(--red)' : 'var(--amber)', fontSize:20 }} />
              <strong>{connected ? 'MongoDB connected' : configured ? 'MongoDB disconnected' : 'Using local storage'}</strong>
            </div>
            <p style={{ color:'var(--txt-m)', lineHeight:1.6, fontSize:13, marginBottom:20 }}>
              {connected
                ? 'Feature data is stored in MongoDB.'
                : configured
                  ? 'MongoDB is configured but currently unreachable. Feature data is not being redirected to local storage, to avoid losing writes.'
                  : 'Your account and feature data are saved on this server. Connect MongoDB to move feature data there. Keep this server data directory until migration finishes.'}
            </p>

            {error && <div className="login-err" style={{ marginBottom:16 }}><i className="fas fa-circle-exclamation" /> {error}</div>}
            {success && <div style={{ background:'var(--green-lo)', color:'var(--green)', padding:12, borderRadius:'var(--radius)', marginBottom:16, fontSize:13 }}>{success}</div>}

            {!connected && (
              <form onSubmit={connect}>
                <div className="login-group">
                  <label className="login-label">MongoDB connection URI</label>
                  <input
                    type="password"
                    className="login-input"
                    placeholder="mongodb+srv://user:password@cluster.mongodb.net/vinnoflow"
                    value={uri}
                    onChange={event => setUri(event.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </div>
                <button type="submit" className="login-btn" disabled={busy}>
                  {busy ? <><i className="fas fa-spinner fa-spin" /> Connecting and migrating…</> : 'Connect MongoDB'}
                </button>
              </form>
            )}
          </>
        )}
      </section>
    </Layout>
  );
}
