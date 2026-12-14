import React, { createContext, useContext, useReducer, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authAPI, getToken, setToken, removeToken, getStoredUser, setStoredUser } from '../services/api';

const AUTH_RESET_MARKER_KEY = 'vibestream_auth_reset_v223';

const AuthContext = createContext(null);

const initialState = {
  user: null,
  token: null,
  isLoading: true,
  isAuthenticated: false,
  error: null,
};

function authReducer(state, action) {
  switch (action.type) {
    case 'SET_LOADING':
      return { ...state, isLoading: action.payload };
    case 'LOGIN_SUCCESS':
      return { ...state, user: action.payload.user, token: action.payload.token, isAuthenticated: true, isLoading: false, error: null };
    case 'LOGOUT':
      return { ...initialState, isLoading: false };
    case 'UPDATE_USER':
      return { ...state, user: action.payload };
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
      const alreadyReset = await AsyncStorage.getItem(AUTH_RESET_MARKER_KEY).catch(() => null);
      if (!alreadyReset) {
        await removeToken();
        await AsyncStorage.setItem(AUTH_RESET_MARKER_KEY, '1').catch(() => {});
        dispatch({ type: 'SET_LOADING', payload: false });
        return;
      }

      const [token, user] = await Promise.all([getToken(), getStoredUser()]);
      if (token && user) {
        let response;
        try {
          response = await authAPI.getMe();
        } catch (error) {
          if ([401, 403, 404].includes(error.status)) {
            await removeToken();
            dispatch({ type: 'SET_LOADING', payload: false });
            return;
          }
          dispatch({ type: 'LOGIN_SUCCESS', payload: { user, token } });
          return;
        }
        await setStoredUser(response.user);
        dispatch({ type: 'LOGIN_SUCCESS', payload: { user: response.user, token } });
      } else {
        await removeToken();
        dispatch({ type: 'SET_LOADING', payload: false });
      }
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
      await setToken(data.token);
      await setStoredUser(data.user);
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
      await setToken(data.token);
      await setStoredUser(data.user);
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
      await setToken(data.token);
      await setStoredUser(data.user);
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
      await setToken(data.token);
      await setStoredUser(data.user);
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
      await setToken(data.token);
      await setStoredUser(data.user);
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
      await setStoredUser(data.user);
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
