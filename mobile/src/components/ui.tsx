import React from 'react';
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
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

const styles = StyleSheet.create({
  btn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  big: { paddingVertical: 18, borderRadius: 16 },
  label: { fontSize: 15, fontWeight: '700' },
  bigLabel: { fontSize: 20, fontWeight: '800', letterSpacing: 0.5 },
});
