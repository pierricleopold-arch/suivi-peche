import React from 'react';
import {
  InputAccessoryView,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { COLORS } from '../config';

type BtnProps = {
  label: string;
  onPress: () => void;
  color?: string;
  textColor?: string;
  big?: boolean;
  outline?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Btn({ label, onPress, color = COLORS.navy, textColor = '#fff', big, outline, disabled, style }: BtnProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.btn,
        big && styles.big,
        outline ? { backgroundColor: '#fff', borderWidth: 2, borderColor: color } : { backgroundColor: color },
        (pressed || disabled) && { opacity: 0.6 },
        style,
      ]}
    >
      <Text style={[styles.label, big && styles.bigLabel, { color: outline ? color : textColor }]}>{label}</Text>
    </Pressable>
  );
}

/** Bouton rond ✕ pour fermer (grande zone de toucher). */
export function CloseButton({ onPress, light }: { onPress: () => void; light?: boolean }) {
  return (
    <Pressable onPress={onPress} hitSlop={14} style={({ pressed }) => [styles.close, light && styles.closeLight, pressed && { opacity: 0.6 }]} accessibilityLabel="Fermer">
      <Text style={[styles.closeText, light && { color: '#fff' }]}>✕</Text>
    </Pressable>
  );
}

/** En-tête de fenêtre : titre + ✕. */
export function ModalHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <View style={styles.header}>
      <Text style={styles.headerTitle} numberOfLines={1}>
        {title}
      </Text>
      <CloseButton onPress={onClose} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Clavier : barre « OK » au-dessus du clavier sur iPhone (le pavé numérique
// n'a pas de touche pour se fermer), touche ✓ sur Android.
// ---------------------------------------------------------------------------
export const DONE_BAR_ID = 'barre-ok';

export function KeyboardDoneBar() {
  if (Platform.OS !== 'ios') return null;
  return (
    <InputAccessoryView nativeID={DONE_BAR_ID}>
      <View style={styles.doneBar}>
        <Pressable onPress={() => Keyboard.dismiss()} hitSlop={10}>
          <Text style={styles.doneText}>OK</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}

/** Champ de saisie qui se ferme proprement (OK sur iPhone, ✓ sur Android). */
export function Field(props: TextInputProps) {
  return (
    <TextInput
      placeholderTextColor={COLORS.muted}
      returnKeyType="done"
      inputAccessoryViewID={Platform.OS === 'ios' ? DONE_BAR_ID : undefined}
      {...props}
      style={[styles.input, props.style]}
    />
  );
}

const styles = StyleSheet.create({
  btn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  big: { paddingVertical: 18, borderRadius: 16 },
  label: { fontSize: 15, fontWeight: '700' },
  bigLabel: { fontSize: 20, fontWeight: '800', letterSpacing: 0.5 },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#EEF1F4',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeLight: { backgroundColor: 'rgba(255,255,255,0.2)' },
  closeText: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: '#fff',
    gap: 12,
  },
  headerTitle: { flex: 1, fontSize: 19, fontWeight: '800', color: COLORS.text },
  doneBar: {
    backgroundColor: '#F1F3F5',
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignItems: 'flex-end',
  },
  doneText: { fontSize: 17, fontWeight: '800', color: COLORS.sea },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: COLORS.text,
    backgroundColor: '#fff',
  },
});
