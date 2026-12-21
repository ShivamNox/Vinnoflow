import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({
    loading: true,
    authenticated: false,
    user: null,
  });

  const fetchMe = useCallback(async () => {
    try {
      const meRes = await fetch('/api/me', { credentials: 'include' });
      const meData = await meRes.json();
      setState({
        loading: false,
        authenticated: meData.authenticated || false,
        user: meData.user || null,
      });
    } catch {
      setState({ loading: false, authenticated: false, user: null });
    }
  }, []);

  useEffect(() => { fetchMe(); }, [fetchMe]);

  const authenticate = async (path, body) => {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (data.ok) {
      await fetchMe();
      return { ok: true };
    }
    return { ok: false, error: data.error || 'Request failed' };
  };

  const login = (email, password) => authenticate('/login', { email, password });
  const register = (email, password, confirmPassword) =>
    authenticate('/register', { email, password, confirmPassword });

  const logout = async () => {
    await fetch('/logout', { credentials: 'include' });
    setState(prev => ({ ...prev, loading: false, authenticated: false, user: null }));
  };

  const refreshUser = fetchMe;

  return (
    <AuthContext.Provider value={{ ...state, login, register, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
