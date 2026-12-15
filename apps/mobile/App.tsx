import { useEffect, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { translate, type Locale, type LoginResponse, type Me, type MessageKey, type Role } from '@edu/shared';
import { api, session, setUiLocale } from './src/api';
import { Btn, Card, StateView, colors, styles } from './src/ui';
import { GuardianHome, TeacherToday } from './src/screens';

/** Roles that have mobile screens in phase 1. Others see a pointer to the web app. */
const MOBILE_ROLES: Role[] = ['teacher', 'guardian'];

export default function App() {
  const [locale, setLocale] = useState<Locale>('sq');
  const t = (k: MessageKey) => translate(locale, k);
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(null);

  useEffect(() => {
    (async () => {
      const s = await session.load();
      if (s.token) {
        try { const m = await api<Me>('/v1/me'); setMe(m); setOrgId(s.orgId ?? m.memberships[0]?.orgId ?? null); } catch { await session.setToken(null); }
      }
      setReady(true);
    })();
  }, []);

  const membership = me?.memberships.find((m) => m.orgId === orgId);
  const roles = (membership?.roles ?? []).filter((r) => MOBILE_ROLES.includes(r));
  useEffect(() => { if (roles.length && (!role || !roles.includes(role))) setRole(roles[0]!); }, [roles.join(','), role]); // eslint-disable-line react-hooks/exhaustive-deps

  const logout = async () => { await api('/v1/auth/logout', {}).catch(() => undefined); await session.setToken(null); await session.setOrg(null); setMe(null); setRole(null); };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
      <StatusBar style="light" />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, backgroundColor: colors.navy }}>
        <Text style={{ fontWeight: '700', fontSize: 17, color: '#fff' }} numberOfLines={1}>{membership?.orgName ?? t('app.name')}</Text>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {(['sq', 'en', 'de'] as Locale[]).map((l) => (
            <Pressable key={l} accessibilityRole="button" accessibilityState={{ selected: locale === l }} onPress={() => { setLocale(l); setUiLocale(l); }} style={{ padding: 6, minWidth: 40, minHeight: 36, justifyContent: 'center', alignItems: 'center', borderRadius: 8, backgroundColor: locale === l ? '#fff' : 'transparent' }}>
              <Text style={{ color: locale === l ? colors.navy : '#bdcbe2', fontWeight: '700' }}>{l.toUpperCase()}</Text>
            </Pressable>
          ))}
          {me && <Pressable accessibilityRole="button" onPress={() => void logout()} style={{ padding: 6, minHeight: 36, justifyContent: 'center' }}><Text style={{ color: '#fff', fontWeight: '600' }}>{t('nav.logout')}</Text></Pressable>}
        </View>
      </View>
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {!ready ? <StateView loading retryLabel="" offlineLabel="" /> : !me ? (
        <Login t={t} onDone={async (token, m) => { await session.setToken(token); const first = m.memberships[0]?.orgId ?? null; await session.setOrg(first); setOrgId(first); setMe(m); }} />
      ) : (
        <View style={{ flex: 1 }}>
          {/* Explicit school and role switching (requirement 08). */}
          <ScrollView horizontal style={{ flexGrow: 0, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: colors.border }} contentContainerStyle={{ padding: 8, gap: 8 }}>
            {me.memberships.length > 1 && me.memberships.map((m) => (
              <Chip key={m.orgId} label={m.orgName} active={m.orgId === orgId} onPress={async () => { await session.setOrg(m.orgId); setOrgId(m.orgId); setRole(null); }} />
            ))}
            {roles.map((r) => <Chip key={r} label={t(`role.${r}` as MessageKey)} active={r === role} onPress={() => setRole(r)} />)}
          </ScrollView>
          {role === 'teacher' && <TeacherToday key={`${orgId}-t`} t={t} />}
          {role === 'guardian' && <GuardianHome key={`${orgId}-g`} t={t} />}
          {!role && <Card><Text>{membership?.orgName}: {t('common.empty')} (web)</Text></Card>}
        </View>
      )}
      </View>
    </SafeAreaView>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress}
      style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, minHeight: 40, justifyContent: 'center', borderWidth: 1, borderColor: active ? colors.primary : colors.border, backgroundColor: active ? colors.primary : '#fff' }}>
      <Text style={{ fontWeight: '600', color: active ? '#fff' : colors.text }}>{label}</Text>
    </Pressable>
  );
}

function Login({ t, onDone }: { t: (k: MessageKey) => string; onDone: (token: string, me: Me) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      if (mfaToken) {
        // Second factor: the pending session becomes usable only after a valid code.
        const r = await api<{ me: Me }>('/v1/auth/mfa/verify', { code });
        await onDone(mfaToken, r.me);
        return;
      }
      const r = await api<LoginResponse>('/v1/auth/login', { email, password });
      if (r.mfaRequired || !r.me) { await session.setToken(r.token); setMfaToken(r.token); return; }
      await onDone(r.token, r.me);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <Text style={styles.h1} accessibilityRole="header">{t('login.title')}</Text>
      {mfaToken ? (
        <TextInput accessibilityLabel={t('mfa.code')} placeholder={t('mfa.code')} keyboardType="number-pad" textContentType="oneTimeCode" maxLength={6} value={code} onChangeText={setCode} style={styles.input} />
      ) : (<>
      <TextInput accessibilityLabel={t('login.email')} placeholder={t('login.email')} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} style={styles.input} />
      <TextInput accessibilityLabel={t('login.password')} placeholder={t('login.password')} secureTextEntry value={password} onChangeText={setPassword} style={styles.input} />
      </>)}
      {error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error === 'offline' ? 'Offline' : error}</Text>}
      <Btn label={mfaToken ? t('mfa.verify') : t('login.submit')} onPress={() => void submit()} disabled={busy} />
      <Text style={styles.muted}>{t('login.demo')}</Text>
      <Text style={styles.muted}>teacher@scantech.test · guardian@scantech.test</Text>
    </ScrollView>
  );
}
