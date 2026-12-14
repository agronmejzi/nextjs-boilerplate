import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import type { MessageKey, Occurrence, RosterEntry, StudentSummary, TeachingSessionView, TimelineEvent } from '@edu/shared';
import * as Location from 'expo-location';
import { api, ApiRequestError, newKey } from './api';
import { Btn, Card, Pill, StateView, colors, styles } from './ui';

type T = (k: MessageKey) => string;

function useLoad<D>(path: string | null) {
  const [data, setData] = useState<D | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true); setError(null);
    try { setData(await api<D>(path)); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, loading, reload: load };
}

const hm = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const dayLabel = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));

// ------------------------------------------------------------------ Teacher: Today's Schedule

export function TeacherToday({ t }: { t: T }) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' }).format(new Date());
  const list = useLoad<Occurrence[]>(`/v1/teacher/today?date=${today}`);
  const policy = useLoad<VerificationPolicy>('/v1/me/verification-policy');
  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={<RefreshControl refreshing={list.loading} onRefresh={list.reload} />}>
      <Text style={styles.h1} accessibilityRole="header">{t('teacher.today')}</Text>
      <StateView error={list.error} onRetry={list.reload} retryLabel={t('common.retry')} offlineLabel="Offline" />
      {list.data?.length === 0 && <Text style={styles.muted}>{t('teacher.noClasses')}</Text>}
      {list.data?.map((o) => <ClassCard key={o.id} o={o} t={t} policy={policy.data} />)}
    </ScrollView>
  );
}

interface VerificationPolicy { mode: 'off' | 'flag' | 'require'; methods: ('room_qr' | 'location' | 'network')[]; checkAt: ('start' | 'end')[] }
type Fix = { lat: number; lng: number; accuracy?: number };

function ClassCard({ o, t, policy }: { o: Occurrence; t: T; policy: VerificationPolicy | null }) {
  const [teaching, setTeaching] = useState<TeachingSessionView | null>(o.teaching);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [needReason, setNeedReason] = useState(false);
  const key = useRef<{ action: string; key: string } | null>(null);
  const state = teaching?.state ?? 'not_started';
  const [code, setCode] = useState('');
  const [fix, setFix] = useState<Fix | null>(null);
  const [locating, setLocating] = useState(false);
  const nextChecked = state === 'not_started' ? 'start' : state === 'ended' ? null : 'end';
  const verifying = !!policy && policy.mode !== 'off' && !!nextChecked && policy.checkAt.includes(nextChecked);

  // Requirement 19: one reading at the moment of the tap, with permission; nothing is tracked afterwards.
  async function shareLocation() {
    setError(null); setLocating(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') { setError(t('verify.geoDenied')); return; }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setFix({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : undefined });
    } catch { setError(t('verify.geoDenied')); } finally { setLocating(false); }
  }

  async function act(action: 'start' | 'pause' | 'resume' | 'end') {
    setError(null); setPending(action);
    // Same key on retry after a dropped connection, so the server applies the action once.
    if (key.current?.action !== action) key.current = { action, key: newKey() };
    try {
      const r = await api<{ teaching: TeachingSessionView }>(`/v1/occurrences/${o.id}/session-actions`, {
        action, idempotencyKey: key.current.key, manualExceptionReason: needReason && reason ? reason : undefined,
        verification: verifying && (action === 'start' || action === 'end') ? { roomCode: code.trim() || undefined, location: fix ?? undefined } : undefined,
      });
      setTeaching(r.teaching); key.current = null; setNeedReason(false); setFix(null); setCode('');
    } catch (e) {
      if (e instanceof ApiRequestError && (e.code === 'outside_start_window' || e.code === 'verification_failed')) setNeedReason(true);
      if (e instanceof ApiRequestError && e.status !== 0) key.current = null;
      setError((e as Error).message);
    } finally { setPending(null); }
  }

  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={styles.h2}>{o.groupName}</Text>
        <Pill label={t(`state.${state}` as MessageKey)} tone={state === 'in_progress' ? 'green' : state === 'paused' ? 'amber' : 'slate'} />
      </View>
      <Text style={styles.muted}>{hm(o.startsAt)}–{hm(o.endsAt)} · {o.roomName}</Text>
      {pending && <Pill label={`… ${pending}`} tone="amber" />}
      {verifying && policy && (
        <View style={{ gap: 6, padding: 8, borderRadius: 8, backgroundColor: colors.primarySoft }}>
          <Text style={{ fontWeight: '600' }}>{t('verify.title')}{policy.mode === 'require' ? ` · ${t('verify.required')}` : ''}</Text>
          {policy.methods.includes('room_qr') && (
            <TextInput accessibilityLabel={t('verify.roomCode')} placeholder={t('verify.roomCode')} autoCapitalize="characters" value={code} onChangeText={setCode} style={styles.input} />
          )}
          {policy.methods.includes('location') && (fix
            ? <Pill label={t('verify.locationTaken')} tone="green" />
            : <Btn label={locating ? '…' : t('verify.shareLocation')} variant="secondary" onPress={() => void shareLocation()} disabled={locating} />)}
          {policy.methods.includes('network') && <Text style={styles.muted}>{t('verify.networkAuto')}</Text>}
          <Text style={styles.muted}>{t('verify.privacy')}</Text>
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {state === 'not_started' && <Btn label={t('teacher.start')} onPress={() => void act('start')} disabled={!!pending} />}
        {state === 'in_progress' && <Btn label={t('teacher.pause')} variant="secondary" onPress={() => void act('pause')} disabled={!!pending} />}
        {state === 'paused' && <Btn label={t('teacher.resume')} onPress={() => void act('resume')} disabled={!!pending} />}
        {(state === 'in_progress' || state === 'paused') && <Btn label={t('teacher.end')} variant="danger" onPress={() => void act('end')} disabled={!!pending} />}
      </View>
      {needReason && <TextInput accessibilityLabel={t('teacher.manualReason')} placeholder={t('teacher.manualReason')} value={reason} onChangeText={setReason} style={styles.input} />}
      {error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error === 'offline' ? 'Offline: provo përsëri / try again' : error}</Text>}
      {teaching?.state === 'ended' && <Text>{t('teacher.payable')}: {teaching.payableMinutes}</Text>}
      <Roster occurrenceId={o.id} started={!!teaching} t={t} />
    </Card>
  );
}

function Roster({ occurrenceId, started, t }: { occurrenceId: string; started: boolean; t: T }) {
  const roster = useLoad<RosterEntry[]>(`/v1/occurrences/${occurrenceId}/roster`);
  const [marks, setMarks] = useState<Record<string, 'present' | 'late' | 'absent'>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (roster.data) setMarks(Object.fromEntries(roster.data.map((r) => [r.studentId, r.attendance ?? 'present']))); }, [roster.data]);
  const cycle = (s: string) => (s === 'present' ? 'late' : s === 'late' ? 'absent' : 'present') as 'present' | 'late' | 'absent';
  async function confirm() {
    setError(null);
    try { await api(`/v1/occurrences/${occurrenceId}/attendance`, { records: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })) }); await roster.reload(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 8, gap: 6 }}>
      <Text style={{ fontWeight: '600' }}>{t('teacher.attendance')}</Text>
      {!started && <Text style={styles.muted}>{t('teacher.startFirst')}</Text>}
      {roster.data?.map((r) => (
        <Pressable key={r.studentId} disabled={!started} accessibilityRole="button" accessibilityLabel={`${r.name}: ${t(`att.${marks[r.studentId] ?? 'present'}` as MessageKey)}`}
          onPress={() => setMarks({ ...marks, [r.studentId]: cycle(marks[r.studentId] ?? 'present') })}
          style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, minHeight: 44, alignItems: 'center' }}>
          <Text>{r.name} {r.attendance ? '✓' : ''}</Text>
          <Pill label={t(`att.${marks[r.studentId] ?? 'present'}` as MessageKey)} tone={marks[r.studentId] === 'absent' ? 'amber' : 'green'} />
        </Pressable>
      ))}
      {error && <Text style={{ color: colors.danger }}>{error}</Text>}
      <Btn label={t('teacher.confirmAttendance')} onPress={() => void confirm()} disabled={!started || !roster.data?.length} />
    </View>
  );
}

// ------------------------------------------------------------------ Guardian: child switcher + timeline

export function GuardianHome({ t }: { t: T }) {
  const kids = useLoad<StudentSummary[]>('/v1/guardian/children');
  const [childId, setChildId] = useState<string | null>(null);
  useEffect(() => { if (!childId && kids.data?.[0]) setChildId(kids.data[0].id); }, [kids.data, childId]);
  const child = kids.data?.find((k) => k.id === childId);
  const tl = useLoad<TimelineEvent[]>(childId ? `/v1/students/${childId}/timeline` : null);
  return (
    <View style={{ flex: 1, padding: 16 }}>
      <Text style={styles.h1} accessibilityRole="header">{t('guardian.title')}</Text>
      <StateView loading={kids.loading && !kids.data} error={kids.error} onRetry={kids.reload} retryLabel={t('common.retry')} offlineLabel="Offline" />
      {kids.data?.length === 0 && <Text style={styles.muted}>{t('guardian.noChildren')}</Text>}
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 8, marginVertical: 12, flexWrap: 'wrap' }}>
        {kids.data?.map((k) => (
          <Pressable key={k.id} accessibilityRole="tab" accessibilityState={{ selected: k.id === childId }} onPress={() => setChildId(k.id)}
            style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, backgroundColor: k.id === childId ? colors.primary : '#fff', borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: k.id === childId ? '#fff' : colors.text, fontWeight: '600' }}>{k.firstName}</Text>
          </Pressable>
        ))}
      </View>
      {child && <Text style={[styles.h2, { marginBottom: 8 }]}>{child.firstName} {child.lastName}</Text>}
      <StateView error={tl.error} onRetry={tl.reload} retryLabel={t('common.retry')} offlineLabel="Offline" />
      <FlatList
        data={tl.data ?? []}
        keyExtractor={(e) => e.id}
        refreshControl={<RefreshControl refreshing={tl.loading} onRefresh={tl.reload} />}
        ListEmptyComponent={tl.data ? <Text style={styles.muted}>{t('common.empty')}</Text> : undefined}
        renderItem={({ item: e }) => (
          <Card>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontWeight: '600' }}>{t(`tl.${e.type}` as MessageKey)}</Text>
              <Text style={{ fontWeight: '700', fontSize: 16 }}>{hm(e.occurredAt)}</Text>
            </View>
            <Text style={styles.muted}>{dayLabel(e.occurredAt)} · {e.groupName}</Text>
            <Pill label={e.verification === 'verified_teacher' ? t('guardian.verified') : t('guardian.classOnly')} tone={e.verification === 'verified_teacher' ? 'green' : 'slate'} />
          </Card>
        )}
      />
    </View>
  );
}
