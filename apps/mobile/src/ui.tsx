import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

export const colors = { primary: '#1d4ed8', danger: '#b91c1c', text: '#0f172a', muted: '#475569', border: '#e2e8f0', bg: '#f8fafc', green: '#166534', amber: '#92400e' };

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
  const bg = { slate: '#f1f5f9', green: '#dcfce7', amber: '#fef3c7' }[tone];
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
  btn: { borderRadius: 8, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', borderColor: colors.border, minHeight: 44, justifyContent: 'center' },
  btnText: { fontWeight: '600', fontSize: 16 },
  card: { backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 12, gap: 8 },
  pill: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, fontWeight: '600', overflow: 'hidden' },
  error: { padding: 12, gap: 8, backgroundColor: '#fef2f2', borderRadius: 8, margin: 8 },
  h1: { fontSize: 22, fontWeight: '700', color: colors.text },
  h2: { fontSize: 17, fontWeight: '700', color: colors.text },
  muted: { color: colors.muted },
  input: { borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 8, padding: 12, fontSize: 16, backgroundColor: '#fff' },
});
