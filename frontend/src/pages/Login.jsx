import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export default function Login() {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email || !password) { setError('Please enter email and password.'); return; }
    setError('');
    setLoading(true);
    try {
      const result = creating
        ? await register(email, password, confirmPassword)
        : await login(email, password);
      if (result.ok) navigate('/');
      else setError(result.error || (creating ? 'Account creation failed' : 'Login failed'));
    } catch (requestError) {
      setError(requestError.message || 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-body">
      <div className="login-card">
        <div className="login-logo">
          <div className="login-logo-icon">
            <i className="fas fa-bolt" />
          </div>
          <div>
            <div className="login-logo-name">Vinno<span>flow</span></div>
            <div className="login-logo-sub">Your personal automation hub</div>
          </div>
        </div>

        {error && (
          <div className="login-err">
            <i className="fas fa-circle-exclamation" />
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="login-group">
            <label className="login-label">Email address</label>
            <input
              type="email"
              className="login-input"
              placeholder="admin@example.com"
              value={email}
              onChange={e => setEmail(e.target.value)}
              autoFocus
              autoComplete="email"
              required
            />
          </div>
          <div className="login-group">
            <label className="login-label">Password</label>
            <input
              type="password"
              className="login-input"
              placeholder="••••••••"
              value={password}
              onChange={e => setPassword(e.target.value)}
              autoComplete={creating ? 'new-password' : 'current-password'}
              minLength={creating ? 8 : undefined}
              required
            />
          </div>
          {creating && (
            <div className="login-group">
              <label className="login-label">Confirm password</label>
              <input
                type="password"
                className="login-input"
                placeholder="••••••••"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
              />
            </div>
          )}
          <button type="submit" className="login-btn" disabled={loading}>
            {loading
              ? <><i className="fas fa-spinner fa-spin" /> Please wait…</>
              : creating ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <button
          type="button"
          className="btn bs"
          style={{ width:'100%', marginTop:12 }}
          onClick={() => { setCreating(value => !value); setError(''); setPassword(''); setConfirmPassword(''); }}
        >
          {creating ? 'Already have an account? Sign in' : 'First time here? Create account'}
        </button>

        <div style={{ fontSize:12, color:'var(--txt-d)', textAlign:'center', marginTop:16 }}>
          No database setup needed to create your account.
        </div>
        <div className="login-footer">
          Vinnoflow · Telegram-powered cloud storage
        </div>
      </div>
    </div>
  );
}
