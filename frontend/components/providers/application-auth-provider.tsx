'use client';
import { createContext, useContext } from 'react';
import { useFirebaseAuth } from '@/frontend/components/providers/firebase-auth-provider';
import { FirebaseAccountBridge } from '@/frontend/features/auth/firebase-account-bridge';
import type { WebsiteNavigation } from '@/shared/contracts/application-auth';

type User = { id: string; lastName: string | null; imageUrl: string | null; firstName: string | null; username: string | null; fullName: string | null; email: string | null; emailVerified?: boolean | null };
type State = { user: User | null; signOut: () => Promise<void>; openUserProfile: () => void; accountStatus?: { loading: boolean; error: string; reload?: () => Promise<void> } };
const AuthContext = createContext<State | null>(null);
const NavigationContext = createContext<WebsiteNavigation | null>(null);

function FirebaseBridge({ children }: { children: React.ReactNode }) {
  const { user, logout } = useFirebaseAuth();
  return <FirebaseAccountBridge key={user?.uid??'signed-out'} provide={({profile,open,loading,error,reload})=><AuthContext.Provider value={{user:user?{id:user.uid,lastName:profile?.last_name||null,imageUrl:profile?.avatarUrl??null,firstName:profile?.first_name||user.displayName?.split(' ')[0]||null,username:null,fullName:[profile?.first_name,profile?.last_name].filter(name=>typeof name==='string'&&name.trim()).join(' ').trim().replace(/\s+/g,' ')||user.displayName?.trim().replace(/\s+/g,' ')||null,email:user.email,emailVerified:user.emailVerified}:null,accountStatus:{loading,error,reload},signOut:logout,openUserProfile:open}}>{children}</AuthContext.Provider>}/>;
}
export function ApplicationAuthProvider({ children }: { children: React.ReactNode }) {
  return <FirebaseBridge>{children}</FirebaseBridge>;
}
export function useApplicationAuth() {
  const state = useContext(AuthContext);
  if (!state) throw new Error('ApplicationAuthProvider required');
  return state;
}
export function WebsiteNavigationProvider({ value, children }: { value: WebsiteNavigation; children: React.ReactNode }) {
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}
export const useWebsiteNavigation = () => useContext(NavigationContext);
