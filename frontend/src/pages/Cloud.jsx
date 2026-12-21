import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import Layout from '../components/Layout.jsx';

function Modal({ open, onClose, title, children }) {
  if (!open) return null;
  return (
    <div className="mo open" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="md">
        <div className="mdt">{title}</div>
        <button className="mdc" onClick={onClose}><i className="fas fa-times" /></button>
        {children}
      </div>
    </div>
  );
}

export default function Cloud() {
  const navigate = useNavigate();

  const [folders,    setFolders]    = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [error,      setError]      = useState('');
  const [tgStatus,   setTgStatus]   = useState({ configured: false, connected: false, storageReady: false });

  // Modals
  const [showNew,    setShowNew]    = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showSetup,  setShowSetup]  = useState(false);

  const [newName,    setNewName]    = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [twoFactorPassword, setTwoFactorPassword] = useState('');
  const [authStep, setAuthStep] = useState('phone');
  const [codeViaApp, setCodeViaApp] = useState(true);
  const [renameFld,  setRenameFld]  = useState(null);
  const [renameVal,  setRenameVal]  = useState('');
  const [deleteFld,  setDeleteFld]  = useState(null);
  const [busy,       setBusy]       = useState(false);
  const [msg,        setMsg]        = useState('');

  const [openMenu, setOpenMenu] = useState(null);
  const menuRef = useRef(null);

  useEffect(() => {
    fetchFolders();
    fetchTgStatus();
  }, []);

  useEffect(() => {
    const close = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const fetchFolders = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/cloud/folders', { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load folders');
      const data = await res.json();
      setFolders(data.folders || []);
    } catch (e) { setError(e.message); }
    setLoading(false);
  };

  const fetchTgStatus = async () => {
    try {
      const res = await fetch('/cloud/setup-status', { credentials: 'include' });
      const data = await res.json();
      setTgStatus(data);
    } catch {}
  };

  const api = async (path, body) => {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    return res.json();
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    const data = await api('/cloud/folder', { name: newName.trim() });
    setBusy(false);
    if (data.ok) {
      setShowNew(false); setNewName('');
      fetchFolders();
    } else {
      setMsg(data.error || 'Failed to create folder');
    }
  };

  const handleRename = async (e) => {
    e.preventDefault();
    if (!renameVal.trim()) return;
    setBusy(true);
    const data = await api('/cloud/folder/rename', { folderId: renameFld.folderId, newName: renameVal.trim() });
    setBusy(false);
    if (data.ok) {
      setShowRename(false);
      fetchFolders();
    } else {
      setMsg(data.error || 'Failed');
    }
  };

  const handleDelete = async () => {
    if (!deleteFld) return;
    setBusy(true);
    await api(`/cloud/folder/${encodeURIComponent(deleteFld.name)}/delete`, {});
    setBusy(false);
    setShowDelete(false); setDeleteFld(null);
    fetchFolders();
  };

  const handleSendCode = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const data = await api('/cloud/auth/send-code', { phoneNumber });
      if (data.ok) {
        setCodeViaApp(data.isCodeViaApp);
        setAuthStep('code');
      } else {
        setMsg(data.error || 'Failed');
      }
    } catch (error) {
      setMsg(error.message || 'Could not send Telegram login code.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyCode = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const data = await api('/cloud/auth/verify-code', { code: phoneCode });
      if (data.ok && data.requiresPassword) setAuthStep('password');
      else if (data.ok) await finishTelegramLogin();
      else setMsg(data.error || 'Verification failed');
    } catch (error) {
      setMsg(error.message || 'Telegram code verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPassword = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const data = await api('/cloud/auth/verify-password', { password: twoFactorPassword });
      if (data.ok) await finishTelegramLogin();
      else setMsg(data.error || '2FA verification failed');
    } catch (error) {
      setMsg(error.message || 'Telegram 2FA verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const finishTelegramLogin = async () => {
    await fetchTgStatus();
    setPhoneCode('');
    setTwoFactorPassword('');
    setAuthStep('phone');
    setShowSetup(false);
  };

  const handleEnsureStorage = async () => {
    setBusy(true);
    try {
      const data = await api('/cloud/auth/ensure-storage-channel', {});
      if (data.ok) fetchTgStatus();
      else setMsg(data.error || 'Could not create the Vinnoflow channel');
    } catch (error) {
      setMsg(error.message || 'Could not create the Vinnoflow channel.');
    } finally {
      setBusy(false);
    }
  };

  const navToFolder = (folder) => {
    navigate(`/cloud/folder/${encodeURIComponent(folder.name)}`);
  };

  return (
    <Layout activeNav="/cloud">
      <div className="ph">
        <div>
          <div className="pt"><i className="fas fa-cloud" style={{ marginRight:10, color:'var(--pri)' }} />TG Cloud</div>
          <div className="ps">Your private Vinnoflow channel plus files imported from your Telegram chats</div>
        </div>
        <div className="ba">
          <button className="btn bs" onClick={() => { setMsg(''); fetchTgStatus(); setShowSetup(true); }}>
            <i className="fas fa-bolt" />
            {tgStatus.connected ? 'Telegram connected' : 'Connect Telegram'}
          </button>
          <button className="btn bp" onClick={() => { setMsg(''); setShowNew(true); }}>
            <i className="fas fa-plus" /> New Folder
          </button>
        </div>
      </div>

      {!tgStatus.configured && !loading && (
        <div style={{
          background:'var(--amber-lo)', border:'1px solid rgba(245,158,11,0.3)',
          borderRadius:'var(--radius-lg)', padding:'14px 18px', marginBottom:20,
          display:'flex', alignItems:'center', gap:12, fontSize:13, color:'var(--amber)',
        }}>
          <i className="fas fa-triangle-exclamation" style={{ fontSize:18 }} />
          <div>
            <strong>Telegram sign-in is not configured on this server yet.</strong>{' '}
            Ask your Vinnoflow server administrator to enable it. Users do not need to enter API credentials.
          </div>
        </div>
      )}

      {error && (
        <div className="login-err" style={{ marginBottom:16 }}>
          <i className="fas fa-circle-exclamation" /> {error}
        </div>
      )}

      {loading ? (
        <div className="es">
          <i className="fas fa-spinner fa-spin" style={{ opacity:1, color:'var(--pri)' }} />
          <div>Loading folders…</div>
        </div>
      ) : folders.length === 0 ? (
        <div className="nr">
          <i className="fas fa-folder-open" />
          <div style={{ fontSize:16, fontWeight:600, color:'var(--txt)', marginBottom:8 }}>No folders yet</div>
          <div style={{ fontSize:13, marginBottom:20 }}>Create a folder to organise files in your private Vinnoflow channel.</div>
          <button className="btn bp" onClick={() => setShowNew(true)}>
            <i className="fas fa-plus" /> Create First Folder
          </button>
        </div>
      ) : (
        <div className="fg" ref={menuRef}>
          {folders.map(folder => (
            <div
              key={folder.folderId}
              className={`fc${openMenu === folder.folderId ? ' menu-open' : ''}`}
              onClick={() => navToFolder(folder)}
              role="button" tabIndex={0}
              onKeyDown={e => e.key === 'Enter' && navToFolder(folder)}
            >
              <div style={{ position:'absolute', top:10, right:10, zIndex:10 }}
                onClick={e => e.stopPropagation()}>
                <button
                  className="fmb"
                  onClick={() => setOpenMenu(openMenu === folder.folderId ? null : folder.folderId)}
                >
                  <i className="fas fa-ellipsis-v" />
                </button>
                <div className={`dm${openMenu === folder.folderId ? ' open' : ''}`}>
                  <button className="di" onClick={() => {
                    setRenameFld(folder); setRenameVal(folder.name); setOpenMenu(null); setShowRename(true);
                  }}>
                    <i className="fas fa-pencil" /> Rename
                  </button>
                  <button className="di dng" onClick={() => {
                    setDeleteFld(folder); setOpenMenu(null); setShowDelete(true);
                  }}>
                    <i className="fas fa-trash" /> Delete
                  </button>
                </div>
              </div>
              <div className="fi"><i className="fas fa-folder" /></div>
              <div className="fn">{folder.name}</div>
            </div>
          ))}
        </div>
      )}

      {/* New Folder Modal */}
      <Modal open={showNew} onClose={() => { setShowNew(false); setMsg(''); }} title="Create New Folder">
        <form onSubmit={handleCreate}>
          {msg && <div className="login-err" style={{ marginBottom:14 }}>{msg}</div>}
          <div className="fg2">
            <label className="fl2">Folder Name</label>
            <input
              className="fi2" type="text" placeholder="My Folder"
              value={newName} onChange={e => setNewName(e.target.value)} autoFocus required
            />
          </div>
          <div style={{ display:'flex', gap:8, marginTop:4 }}>
            <button type="button" className="btn bs" style={{ flex:1 }} onClick={() => setShowNew(false)}>Cancel</button>
            <button type="submit" className="btn bp" style={{ flex:2 }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Creating…</> : 'Create Folder'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Rename Modal */}
      <Modal open={showRename} onClose={() => setShowRename(false)} title="Rename Folder">
        <form onSubmit={handleRename}>
          {msg && <div className="login-err" style={{ marginBottom:14 }}>{msg}</div>}
          <div className="fg2">
            <label className="fl2">New Name</label>
            <input
              className="fi2" type="text"
              value={renameVal} onChange={e => setRenameVal(e.target.value)} autoFocus required
            />
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button type="button" className="btn bs" style={{ flex:1 }} onClick={() => setShowRename(false)}>Cancel</button>
            <button type="submit" className="btn bp" style={{ flex:2 }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Renaming…</> : 'Rename'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirm Modal */}
      <Modal open={showDelete} onClose={() => setShowDelete(false)} title="Delete Folder?">
        <p style={{ fontSize:13, color:'var(--txt-m)', marginBottom:20, lineHeight:1.6 }}>
          Are you sure you want to delete <strong style={{ color:'var(--txt)' }}>{deleteFld?.name}</strong>? All files in this folder will be removed from the database.
        </p>
        <div style={{ display:'flex', gap:8 }}>
          <button className="btn bs" style={{ flex:1 }} onClick={() => setShowDelete(false)}>Cancel</button>
          <button className="btn bd" style={{ flex:1 }} onClick={handleDelete} disabled={busy}>
            {busy ? <><i className="fas fa-spinner fa-spin" /> Deleting…</> : 'Delete'}
          </button>
        </div>
      </Modal>

      {/* Setup Telegram Modal */}
      <Modal open={showSetup} onClose={() => setShowSetup(false)} title="Telegram User Login">
        {msg && <div className="login-err" style={{ marginBottom:14 }}>{msg}</div>}
        <p style={{ fontSize:13, color:'var(--txt-m)', marginBottom:16, lineHeight:1.6 }}>
          {tgStatus.connected && tgStatus.storageReady
            ? `Telegram is connected${tgStatus.phoneNumber ? ` as ${tgStatus.phoneNumber}` : ''}. Your private Vinnoflow channel is ready and archived.`
            : !tgStatus.configured
              ? 'Telegram sign-in is not configured on this Vinnoflow server yet. Contact your server administrator; you do not need API credentials.'
              : authStep === 'phone'
                ? 'Enter your phone number in international format. Telegram will send you a login code.'
                : authStep === 'code'
                  ? `Enter the code sent by Telegram${codeViaApp ? ' (check your Telegram app)' : ''}.`
                  : 'Enter your Telegram 2-step verification password.'}
        </p>
        {!tgStatus.connected && tgStatus.configured && authStep === 'phone' && (
          <form onSubmit={handleSendCode}>
            <div className="fg2">
              <label className="fl2">Phone number</label>
              <input className="fi2" type="tel" value={phoneNumber} onChange={e => setPhoneNumber(e.target.value)} placeholder="+14155552671" autoFocus required />
            </div>
            <button type="submit" className="btn bp" style={{ width:'100%' }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Sending code…</> : 'Send login code'}
            </button>
          </form>
        )}
        {!tgStatus.connected && authStep === 'code' && (
          <form onSubmit={handleVerifyCode}>
            <div className="fg2">
              <label className="fl2">Telegram code</label>
              <input className="fi2" inputMode="numeric" autoComplete="one-time-code" value={phoneCode} onChange={e => setPhoneCode(e.target.value)} autoFocus required />
            </div>
            <button type="submit" className="btn bp" style={{ width:'100%' }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Verifying…</> : 'Verify code'}
            </button>
          </form>
        )}
        {!tgStatus.connected && authStep === 'password' && (
          <form onSubmit={handleVerifyPassword}>
            <div className="fg2">
              <label className="fl2">Telegram 2-step verification password</label>
              <input className="fi2" type="password" autoComplete="current-password" value={twoFactorPassword} onChange={e => setTwoFactorPassword(e.target.value)} autoFocus required />
            </div>
            <button type="submit" className="btn bp" style={{ width:'100%' }} disabled={busy}>
              {busy ? <><i className="fas fa-spinner fa-spin" /> Verifying…</> : 'Verify password'}
            </button>
          </form>
        )}
        {tgStatus.connected && !tgStatus.storageReady && (
          <button className="btn bp" style={{ width:'100%' }} onClick={handleEnsureStorage} disabled={busy}>
            {busy ? <><i className="fas fa-spinner fa-spin" /> Creating channel…</> : 'Create Vinnoflow storage channel'}
          </button>
        )}
      </Modal>
    </Layout>
  );
}
