import { useEffect, useRef } from 'react';
import axios from 'axios';

const TOKEN_REFRESH_INTERVAL = 15 * 60 * 1000; // 15 minutes in milliseconds

/**
 * Renews the login token on launch, every 15 minutes, and on coming back to the app. The server
 * decides how long each token lasts; renewing restarts that clock.
 */
export const useTokenRefresh = () => {
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const refreshToken = async () => {
      const token = localStorage.getItem('auth_token');
      if (!token) {
        // No token, user is not logged in
        return;
      }

      try {
        // Get server URL from localStorage or fall back to environment variable
        const serverUrl = localStorage.getItem('server_url') || import.meta.env.VITE_API_URL || '';

        const response = await axios.post(
          `${serverUrl}/api/auth/refresh`,
          {},
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }
        );

        // Not if someone signed out, or another person signed in, while this was on its way
        if (response.data.access_token && localStorage.getItem('auth_token') === token) {
          // Update the token in localStorage
          localStorage.setItem('auth_token', response.data.access_token);
          console.log('[TokenRefresh] Token refreshed successfully');
        }
      } catch (error) {
        console.error('[TokenRefresh] Failed to refresh token:', error);
        // If refresh fails (e.g., token expired), the API interceptor will handle logout
      }
    };

    // Refresh token immediately on mount (if user is logged in)
    refreshToken();

    // Set up periodic refresh
    intervalRef.current = setInterval(refreshToken, TOKEN_REFRESH_INTERVAL);

    // Timers stop while Android has the app in the background, so renew on the way back too
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshToken();
    };
    document.addEventListener('visibilitychange', onVisible);

    // Cleanup on unmount
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, []);
};
