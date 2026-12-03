import { isRevenueCatTransactionInProgress } from '@/services/revenueCat';

import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useRef
} from 'react';

import { base44 } from '@/api/base44Client';
import { appParams } from '@/lib/app-params';
import { createAxiosClient } from '@base44/sdk/dist/utils/axios-client';
import { getAccessToken } from '@base44/sdk';
import { queryClientInstance } from '@/lib/query-client';

import {
  isRevenueCatAvailable,
  setRevenueCatSession,
  clearRevenueCatSession,
  initializeRevenueCat
} from '@/services/revenueCat';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const authGeneration = useRef(0);
  const isLoggingOut = useRef(false);
  const logoutCleanupInProgress = useRef(false);
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [isLoadingPublicSettings, setIsLoadingPublicSettings] = useState(true);
  const [authError, setAuthError] = useState(null);
  const [appPublicSettings, setAppPublicSettings] = useState(null);

  useEffect(() => {
    checkAppState();
  }, []);

  const checkAppState = async () => {
    if (isLoggingOut.current) return;

    let generation = ++authGeneration.current;
    clearRevenueCatSession();

    const isCurrent = () =>
      !isLoggingOut.current &&
      generation === authGeneration.current;
    try {
      setIsLoadingPublicSettings(true);
      setAuthError(null);

      const appClient = createAxiosClient({
        baseURL: `${appParams.serverUrl}/api/apps/public`,
        headers: {
          'X-App-Id': appParams.appId
        },
        token: getAccessToken(),
        interceptResponses: true
      });

      try {
        const publicSettings = await appClient.get(
          `/prod/public-settings/by-id/${appParams.appId}`
        );

        if (!isCurrent()) return;

        setAppPublicSettings(publicSettings);
        setIsLoadingPublicSettings(false);

        if (getAccessToken()) {
          const authRequest = checkUserAuth();
          generation = authGeneration.current;
          try {
            await authRequest;
          } catch {
            // checkUserAuth owns authentication failure handling.
            return;
          }

          if (!isCurrent()) return;
        } else {
          clearRevenueCatSession();
          setUser(null);
          setIsLoadingAuth(false);
          setIsAuthenticated(false);
          setAuthError({
            type: 'auth_required',
            message: 'Authentication required'
          });
        }

        setIsLoadingPublicSettings(false);
      } catch (appError) {
        if (!isCurrent()) return;

        clearRevenueCatSession();
        setUser(null);
        setIsAuthenticated(false);
        setAppPublicSettings(null);

        console.error('App state check failed:', appError);

        if (
          appError.status === 403 &&
          appError.data?.extra_data?.reason
        ) {
          const reason = appError.data.extra_data.reason;

          if (reason === 'auth_required') {
            setAuthError({
              type: 'auth_required',
              message: 'Authentication required'
            });
          } else if (reason === 'user_not_registered') {
            setAuthError({
              type: 'user_not_registered',
              message: 'User not registered for this app'
            });
          } else {
            setAuthError({
              type: reason,
              message: appError.message
            });
          }
        } else {
          setAuthError({
            type: 'unknown',
            message: appError.message || 'Failed to load app'
          });
        }

        setIsLoadingPublicSettings(false);
        setIsLoadingAuth(false);
      }
    } catch (error) {
      if (!isCurrent()) return;

      clearRevenueCatSession();
      setUser(null);
      setIsAuthenticated(false);
      setAppPublicSettings(null);

      console.error('Unexpected error:', error);

      setAuthError({
        type: 'unknown',
        message: error.message || 'An unexpected error occurred'
      });

      setIsLoadingPublicSettings(false);
      setIsLoadingAuth(false);
    }
  };

  const checkUserAuth = async () => {
    if (isLoggingOut.current) return null;
    const generation = ++authGeneration.current;
    clearRevenueCatSession();
    try {
      setIsLoadingAuth(true);

      // This request supersedes any older app-state request.
      setIsLoadingPublicSettings(false);

      const currentUser = await base44.auth.me();

      if (generation !== authGeneration.current) {
        return null;
      }

      if (
        !currentUser ||
        typeof currentUser.id !== 'string' ||
        !currentUser.id.trim()
      ) {
        throw Object.assign(
          new Error('Unable to verify authenticated user identity'),
          { status: 401 }
        );
      }

      if (isRevenueCatAvailable()) {
        try {
          setRevenueCatSession(currentUser.id);

          initializeRevenueCat(currentUser.id).catch(() => {
            console.warn('RevenueCat initialization failed');
          });
        } catch {
          clearRevenueCatSession();
          console.warn('RevenueCat session setup failed');
        }
      }

      setUser(currentUser);
      setIsAuthenticated(true);
      setAuthError(null);
      setIsLoadingAuth(false);

      return currentUser;
    } catch (error) {
      if (generation !== authGeneration.current) {
        return null;
      }

      console.error('User auth check failed:', error);

      clearRevenueCatSession();
      setUser(null);
      setIsAuthenticated(false);
      setIsLoadingAuth(false);

      if (error.status === 401 || error.status === 403) {
        setAuthError({
          type: 'auth_required',
          message: 'Authentication required'
        });
      } else {
        setAuthError({
          type: 'unknown',
          message: error.message || 'Unable to verify your session'
        });
      }

      throw error;
    }
  };

  // Original SDK logout, retained for hosted web flows.
  const logout = (shouldRedirect = true) => {
    if (isRevenueCatTransactionInProgress()) {
      window.alert('Please wait for your subscription transaction to finish before signing out.');
      return;
    }
    authGeneration.current += 1;
    clearRevenueCatSession();
    setUser(null);
    setIsAuthenticated(false);
    setIsLoadingAuth(false);
    setIsLoadingPublicSettings(false);
    setAppPublicSettings(null);
    setAuthError({
      type: 'auth_required',
      message: 'Authentication required'
    });

    if (shouldRedirect) {
      base44.auth.logout(window.location.href);
    } else {
      base44.auth.logout();
    }
  };

  const navigateToLogin = () => {
    base44.auth.redirectToLogin(window.location.href);
  };

  const handleNativeLoginSuccess = async () => {
    if (isLoggingOut.current) return;
    setAuthError(null);
    await checkAppState();
  };

  // Native logout without redirecting to Base44's hosted website.
  const handleNativeLogout = async () => {
    if (isRevenueCatTransactionInProgress()) {
      window.alert('Please wait for your subscription transaction to finish before signing out.');
      return;
    }
    if (logoutCleanupInProgress.current) return;
    logoutCleanupInProgress.current = true;
    isLoggingOut.current = true;
    authGeneration.current += 1;
    clearRevenueCatSession();
    // Hide authenticated content and block sign-in during cleanup.
    setUser(null);
    setIsAuthenticated(false);
    setIsLoadingAuth(true);
    setIsLoadingPublicSettings(false);
    setAppPublicSettings(null);
    setAuthError({
      type: 'auth_required',
      message: 'Authentication required'
    });

    // Stop active React Query requests.
    try {
      await queryClientInstance.cancelQueries();
    } catch {
      console.warn('Query cancellation failed during logout');
    }

    try {
      // Remove locally stored authentication tokens.
      localStorage.removeItem('base44_access_token');
      localStorage.removeItem('token');

      // Clear cached data belonging to the previous user.
      queryClientInstance.clear();

      // Recreate the SDK without the previous authentication token.
      window.location.replace('/');
    } catch {
      logoutCleanupInProgress.current = false;
      console.error('Logout cleanup failed');

      setAuthError({
        type: 'logout_failed',
        message: 'Unable to complete sign-out. Please try signing out again.'
      });

      setIsLoadingAuth(false);
      setIsLoadingPublicSettings(false);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated,
        isLoadingAuth,
        isLoadingPublicSettings,
        authError,
        appPublicSettings,
        logout,
        navigateToLogin,
        checkAppState,
        handleNativeLoginSuccess,
        handleNativeLogout
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
};