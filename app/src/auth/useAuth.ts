import { useContext } from "react";
import { AuthContext, type AuthContextValue } from "./AuthProvider.tsx";

/** Access to the auth state. Must be used inside AuthProvider. */
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider.");
  return value;
}
