import { type PiMemoryEntry } from "../shared/memory";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import {
  Pressable,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";

export type MemoryTheme = {
  colors: {
    accent: string;
    border: string;
    foreground: string;
    foregroundMuted: string;
    statusDanger: string;
    surface0: string;
    surface1: string;
  };
};

export type MemoryRowStyles = {
  actions: StyleProp<ViewStyle>;
  button: StyleProp<ViewStyle>;
  buttonText: StyleProp<TextStyle>;
  dangerText: StyleProp<TextStyle>;
  entry: StyleProp<ViewStyle>;
  entryHead: StyleProp<ViewStyle>;
  entryHeadBody: StyleProp<ViewStyle>;
  chevron: StyleProp<ViewStyle>;
  reviewItem: StyleProp<ViewStyle>;
  reviewBody: StyleProp<TextStyle>;
  entryTitle: StyleProp<TextStyle>;
  expanded: StyleProp<ViewStyle>;
  meta: StyleProp<TextStyle>;
};

function ActionButton({
  styles,
  theme,
  icon,
  label,
  accessibilityLabel,
  disabled,
  danger,
  onPress,
}: {
  styles: MemoryRowStyles;
  theme: MemoryTheme;
  icon: string;
  label: string;
  accessibilityLabel: string;
  disabled: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, disabled ? { opacity: 0.5 } : null]}
    >
      <Icon
        name={icon}
        size={12}
        color={danger ? theme.colors.statusDanger : theme.colors.foreground}
      />
      <Text style={danger ? styles.dangerText : styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function ChangeRow({
  entry,
  styles,
  theme,
  busy,
  onAccept,
  onReject,
}: {
  entry: PiMemoryEntry;
  styles: MemoryRowStyles;
  theme: MemoryTheme;
  busy: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  return (
    <View style={styles.reviewItem}>
      <Text style={styles.entryTitle}>{entry.title}</Text>
      <Text style={styles.meta}>{entry.kind} · {entry.id}</Text>
      <Text style={styles.reviewBody} selectable>{entry.body}</Text>
      {entry.source ? <Text style={styles.meta}>{entry.source}</Text> : null}
      <View style={styles.actions}>
        <ActionButton
          styles={styles}
          theme={theme}
          icon="Check"
          label="Accept"
          accessibilityLabel={`Accept ${entry.id}`}
          disabled={busy}
          onPress={onAccept}
        />
        <ActionButton
          styles={styles}
          theme={theme}
          icon="X"
          label="Reject"
          accessibilityLabel={`Reject ${entry.id}`}
          disabled={busy}
          danger
          onPress={onReject}
        />
      </View>
    </View>
  );
}

export function MemoryRow({
  entry,
  styles,
  theme,
  busy,
  onForget,
}: {
  entry: PiMemoryEntry;
  styles: MemoryRowStyles;
  theme: MemoryTheme;
  busy: boolean;
  onForget: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.entry}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${open ? "Close" : "Open"} ${entry.kind} ${entry.title}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.entryHead}
      >
        <View style={styles.chevron}>
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        </View>
        <View style={styles.entryHeadBody}>
          <Text style={styles.entryTitle}>{entry.title}</Text>
          <Text style={styles.meta}>{entry.kind} · {entry.id}</Text>
        </View>
      </Pressable>
      {open ? (
        <View style={styles.expanded}>
          <Markdown>{entry.body}</Markdown>
          {entry.source ? <Text style={styles.meta}>{entry.source}</Text> : null}
          <View style={styles.actions}>
            <ActionButton
              styles={styles}
              theme={theme}
              icon="Trash2"
              label="Forget"
              accessibilityLabel={`Forget ${entry.id}`}
              disabled={busy}
              danger
              onPress={onForget}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
