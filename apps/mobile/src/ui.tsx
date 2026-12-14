import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

/** Same tokens as the web redesign (Modern Enterprise): navy, brand blue, soft canvas, thin borders. */
export const colors = { primary: '#295ff1', navy: '#101e38', danger: '#b91c1c', text: '#162542', muted: '#4f5f7a', border: '#e2e7ef', bg: '#f5f7fb', green: '#067a52', amber: '#9a5507', primarySoft: '#eef3ff' };

export function Btn({ label, onPress, variant = 'primary', disabled }: { label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger'; disabled?: boolean }) {
  const bg = variant === 'primary' ? colors.primary : variant === 'danger' ? colors.danger : '#fff';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.btn, { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.85 : 1, borderWidth: variant === 'secondary' ? 1 : 0 }]}>
      <Text style={[styles.btnText, { color: variant === 'secondary' ? colors.text : '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Pill({ label, tone = 'slate' }: { label: string; tone?: 'slate' | 'green' | 'amber' }) {
  const bg = { slate: '#eef2f7', green: '#e4f8ef', amber: '#fff3df' }[tone];
  const fg = { slate: colors.text, green: colors.green, amber: colors.amber }[tone];
  return <Text style={[styles.pill, { backgroundColor: bg, color: fg }]}>{label}</Text>;
}

export function StateView({ loading, error, onRetry, retryLabel, offlineLabel }: { loading?: boolean; error?: string | null; onRetry?: () => void; retryLabel: string; offlineLabel: string }) {
  if (loading) return <ActivityIndicator accessibilityLabel="loading" style={{ margin: 16 }} />;
  if (!error) return null;
  return (
    <View accessibilityRole="alert" style={styles.error}>
      <Text style={{ color: colors.danger }}>{error === 'offline' ? offlineLabel : error}</Text>
      {onRetry && <Btn label={retryLabel} variant="secondary" onPress={onRetry} />}
    </View>
  );
}

export const styles = StyleSheet.create({
  btn: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', borderColor: colors.border, minHeight: 44, justifyContent: 'center' },
  btnText: { fontWeight: '600', fontSize: 16 },
  card: { backgroundColor: '#fff', borderRadius: 15, borderWidth: 1, borderColor: colors.border, padding: 16, marginBottom: 12, gap: 8, shadowColor: '#172b51', shadowOpacity: 0.05, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 1 },
  pill: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, fontWeight: '600', overflow: 'hidden' },
  error: { padding: 12, gap: 8, backgroundColor: '#fef2f2', borderRadius: 12, margin: 8 },
  h1: { fontSize: 24, fontWeight: '700', color: colors.text, letterSpacing: -0.5 },
  h2: { fontSize: 17, fontWeight: '700', color: colors.text },
  muted: { color: colors.muted },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12, fontSize: 16, backgroundColor: '#fff' },
});
