import React, { createContext, useContext, useReducer, useEffect } from 'react';
import {
  authAPI,
  getToken,
  setToken,
  removeToken,
  getStoredUser,
  setStoredUser,
  saveLastAccount,
  getLastAccount,
} from '../services/api';

const AuthContext = createContext(null);

const initialState = {
  user: null,
  token: null,
  lastAccount: null,
  isLoading: true,
  isAuthenticated: false,
  error: null,
};

function authReducer(state, action) {
  switch (action.type) {
    case 'SET_LOADING':
      return { ...state, isLoading: action.payload };
    case 'SET_LAST_ACCOUNT':
      return { ...state, lastAccount: action.payload };
    case 'LOGIN_SUCCESS':
      return {
        ...state,
        user: action.payload.user,
        token: action.payload.token,
        lastAccount: action.payload.user || state.lastAccount,
        isAuthenticated: true,
        isLoading: false,
        error: null,
      };
    case 'LOGOUT':
      return { ...initialState, lastAccount: state.lastAccount, isLoading: false };
    case 'UPDATE_USER':
      return { ...state, user: action.payload, lastAccount: action.payload || state.lastAccount };
    case 'SET_ERROR':
      return { ...state, error: action.payload, isLoading: false };
    default:
      return state;
  }
}

export function AuthProvider({ children }) {
  const [state, dispatch] = useReducer(authReducer, initialState);

  async function restoreSession() {
    try {
      const [token, user, lastAcc] = await Promise.all([
        getToken(),
        getStoredUser(),
        getLastAccount(),
      ]);

      if (lastAcc) {
        dispatch({ type: 'SET_LAST_ACCOUNT', payload: lastAcc });
      }

      if (token && user) {
        // Hydrate logged-in session immediately so reopening the app never stalls or forgets login
        dispatch({ type: 'LOGIN_SUCCESS', payload: { user, token } });

        try {
          const response = await authAPI.getMe();
          if (response?.user) {
            const nextToken = response.token || token;
            await setStoredUser(response.user);
            if (response.token) await setToken(response.token);
            await saveLastAccount(response.user);
            dispatch({ type: 'LOGIN_SUCCESS', payload: { user: response.user, token: nextToken } });
          }
        } catch (error) {
          // Only drop session if token signature/expiration itself was rejected; keep session on cold start or network error
          if (error?.status === 401 && /token invalid or expired/i.test(error?.message || '')) {
            await removeToken();
            dispatch({ type: 'LOGOUT' });
          }
        }
        return;
      }

      if (token && !user) {
        try {
          const response = await authAPI.getMe();
          if (response?.user) {
            const nextToken = response.token || token;
            await setStoredUser(response.user);
            if (response.token) await setToken(response.token);
            await saveLastAccount(response.user);
            dispatch({ type: 'LOGIN_SUCCESS', payload: { user: response.user, token: nextToken } });
            return;
          }
        } catch {
          // Could not recover user object yet; fall through
        }
      }

      dispatch({ type: 'SET_LOADING', payload: false });
    } catch (error) {
      dispatch({ type: 'SET_ERROR', payload: error.message || 'Unable to restore the saved sign-in. Please log in again.' });
    }
  }

  // Restore session on mount
  useEffect(() => {
    restoreSession();
  }, []);

  const login = async (email, password) => {
    try {
      dispatch({ type: 'SET_LOADING', payload: true });
      const data = await authAPI.login({ email: email.trim().toLowerCase(), password });
      await Promise.all([setToken(data.token), setStoredUser(data.user), saveLastAccount(data.user)]);
      dispatch({ type: 'LOGIN_SUCCESS', payload: data });
      return { success: true };
    } catch (err) {
      dispatch({ type: 'SET_ERROR', payload: err.message });
      return { success: false, message: err.message };
    }
  };

  const registerWithPhone = async (phoneNumber, password, username) => {
    try {
      dispatch({ type: 'SET_ERROR', payload: null });
      dispatch({ type: 'SET_LOADING', payload: true });
      const data = await authAPI.registerPhone({ phoneNumber, password, username });
      await Promise.all([setToken(data.token), setStoredUser(data.user), saveLastAccount(data.user)]);
      dispatch({ type: 'LOGIN_SUCCESS', payload: data });
      return { success: true };
    } catch (err) {
      dispatch({ type: 'SET_ERROR', payload: err.message });
      return { success: false, message: err.message };
    }
  };

  const loginWithPhonePassword = async (phoneNumber, password) => {
    try {
      dispatch({ type: 'SET_ERROR', payload: null });
      dispatch({ type: 'SET_LOADING', payload: true });
      const data = await authAPI.loginPhone({ phoneNumber, password });
      await Promise.all([setToken(data.token), setStoredUser(data.user), saveLastAccount(data.user)]);
      dispatch({ type: 'LOGIN_SUCCESS', payload: data });
      return { success: true };
    } catch (err) {
      dispatch({ type: 'SET_ERROR', payload: err.message });
      return { success: false, message: err.message };
    }
  };

  const sendPhoneOtp = async (phoneNumber) => {
    try {
      dispatch({ type: 'SET_ERROR', payload: null });
      dispatch({ type: 'SET_LOADING', payload: true });
      const data = await authAPI.sendPhoneOtp(phoneNumber);
      dispatch({ type: 'SET_LOADING', payload: false });
      return { success: true, message: data.message };
    } catch (err) {
      dispatch({ type: 'SET_ERROR', payload: err.message });
      return { success: false, message: err.message };
    }
  };

  const loginWithPhone = async (phoneNumber, code, username) => {
    try {
      dispatch({ type: 'SET_ERROR', payload: null });
      dispatch({ type: 'SET_LOADING', payload: true });
      const data = await authAPI.verifyPhoneOtp(phoneNumber, code, username);
      await Promise.all([setToken(data.token), setStoredUser(data.user), saveLastAccount(data.user)]);
      dispatch({ type: 'LOGIN_SUCCESS', payload: data });
      return { success: true };
    } catch (err) {
      dispatch({ type: 'SET_ERROR', payload: err.message });
      return { success: false, message: err.message };
    }
  };

  const register = async (username, email, password) => {
    try {
      dispatch({ type: 'SET_LOADING', payload: true });
      const data = await authAPI.register({ username, email, password });
      await Promise.all([setToken(data.token), setStoredUser(data.user), saveLastAccount(data.user)]);
      dispatch({ type: 'LOGIN_SUCCESS', payload: data });
      return { success: true };
    } catch (err) {
      dispatch({ type: 'SET_ERROR', payload: err.message });
      return { success: false, message: err.message };
    }
  };

  const logout = async () => {
    await removeToken();
    dispatch({ type: 'LOGOUT' });
  };

  const updateUser = async (userData) => {
    try {
      const data = await authAPI.updateProfile(userData);
      await Promise.all([
        setStoredUser(data.user),
        data.token ? setToken(data.token) : Promise.resolve(),
        saveLastAccount(data.user),
      ]);
      dispatch({ type: 'UPDATE_USER', payload: data.user });
      return { success: true };
    } catch (err) {
      return { success: false, message: err.message };
    }
  };

  const clearError = () => dispatch({ type: 'SET_ERROR', payload: null });

  return (
    <AuthContext.Provider value={{
      ...state,
      login,
      register,
      registerWithPhone,
      loginWithPhonePassword,
      sendPhoneOtp,
      loginWithPhone,
      logout,
      updateUser,
      clearError,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
};
