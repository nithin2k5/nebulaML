"use client";

import { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";

const AuthContext = createContext({});

export const useAuth = () => useContext(AuthContext);

import { API_BASE_URL } from "@/lib/config";
import * as session from "@/lib/session";

const SignInAgain = dynamic(() => import("@/components/SignInAgain"), { ssr: false });

// Before any page sends a request.
session.connect(API_BASE_URL);

const extractError = (detail) => {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => d.msg).join(", ");
  return null;
};

// fetch() has no timeout of its own: if the server accepts the connection
// but never answers — uvicorn mid-reload, or the API blocked on a slow MySQL
// connect during startup — the promise simply never settles. Anything the
// loading screen waits on therefore needs a deadline.
const fetchWithTimeout = async (url, options = {}, timeoutMs = 10000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const [expired, setExpired] = useState(false);

  // The token given to pages stays the same while the same account is signed
  // in. lib/session.js puts the newest one in every request, so renewing it
  // never makes a page load its data again.
  const signIn = useCallback((data) => {
    session.startSession(data);
    setToken(now => now && session.sameUser(now, data.access_token) ? now : data.access_token);
    setUser(now => now?.id === data.user.id ? now : data.user);
  }, []);

  const signOut = useCallback((everywhere) => {
    session.endSession({ everywhere });
    setExpired(false);
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => session.listen({
    onRenew: next => setUser(now => now && next && now.role !== next.role ? { ...now, ...next } : now),
    onExpire: () => setExpired(true),
    onResume: () => setExpired(false),
    onSignOut: () => signOut(false),
  }), [signOut]);

  useEffect(() => {
    session.setActive(!!user);
    if (!user) return;
    const renew = () => { if (!document.hidden) void session.keepAlive(); };
    const interval = setInterval(renew, 30000);
    // A laptop that was asleep wakes up with an old token.
    document.addEventListener("visibilitychange", renew);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [user]);

  // Resolving this is what takes the app off its loading screen, so every path
  // through it — including a thrown storage error or a request that never
  // answers — has to reach the finally block. It previously did not: the
  // localStorage read sat outside the try, and neither fetch had a timeout, so
  // the app could sit on the spinner indefinitely.
  const checkAuth = useCallback(async () => {
    try {
      const saved = session.savedToken();
      if (!saved) {
        setToken(null);
        setUser(null);
        return;
      }

      // An old access token is renewed on the way.
      const response = await fetchWithTimeout(`${API_BASE_URL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${saved}` },
      });

      if (response.ok) {
        const account = await response.json();
        setToken(now => now || session.freshToken(saved));
        setUser(account);
      } else if (session.isActive()) {
        return; // a later check, for a page that is already open
      } else if (response.status === 401 && !session.canRenew()) {
        signOut(false);
      } else {
        setUser(null); // the server has a problem: the saved session may still be good
      }
    } catch (error) {
      // AbortError (the timeout) lands here too, and is the common case when
      // the backend is down or still starting.
      console.error("Auth check failed:", error);
      if (!session.isActive()) setUser(null);
    } finally {
      setLoading(false);
    }
  }, [signOut]);

  const authCheckStarted = useRef(false);

  useEffect(() => {
    // StrictMode runs effects twice in development; without this the auth
    // check fires two overlapping requests on every mount.
    if (authCheckStarted.current) return;
    authCheckStarted.current = true;
    checkAuth();
  }, [checkAuth]);

  const login = async (email) => {
    try {
      const response = await fetchWithTimeout(`${API_BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(extractError(error.detail) || "Login failed");
      }

      const data = await response.json();
      
      if (data.access_token) {
        signIn(data);
        return { success: true, isFastPass: true };
      }

      return { success: true, requiresOtp: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const register = async (username, email, role = "user") => {
    try {
      const response = await fetchWithTimeout(`${API_BASE_URL}/api/auth/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ username, email, role })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(extractError(error.detail) || "Registration failed");
      }

      return { success: true, requiresOtp: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const verifyOtp = async (email, otp) => {
    try {
      const response = await fetchWithTimeout(`${API_BASE_URL}/api/auth/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email, otp })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(extractError(error.detail) || "Verification failed");
      }

      const data = await response.json();
      signIn(data);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const resendOtp = async (email) => {
    try {
      const response = await fetchWithTimeout(`${API_BASE_URL}/api/auth/resend-otp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(extractError(error.detail) || "Failed to resend OTP");
      }

      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const logout = async () => {
    // Revoke the refresh token server-side; without this it stays usable for
    // its full lifetime even after the client forgets it.
    // The refresh token that is given up has to be the newest one.
    await session.keepAlive();
    const { access: accessToken, refresh: refreshToken } = session.current();
    session.setActive(false);
    if (accessToken) {
      try {
        await fetchWithTimeout(`${API_BASE_URL}/api/auth/logout`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
        });
      } catch {
        // Sign the user out locally regardless of whether the call lands.
      }
    }
    signOut(true);
    router.push("/login");
  };

  const hasPermission = (permission) => {
    if (!user || !user.permissions) return false;
    return user.permissions.includes(permission);
  };

  const isAdmin = () => {
    return user?.role === "admin";
  };

  const value = {
    user,
    token,
    loading,
    login,
    register,
    verifyOtp,
    resendOtp,
    logout,
    hasPermission,
    isAdmin,
    checkAuth
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
      {expired && user && <SignInAgain />}
    </AuthContext.Provider>
  );
}

