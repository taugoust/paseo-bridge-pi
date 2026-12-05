import { type PiMemoryEntry } from "../shared/memory";
import { memoryDetail, memoryMeta, memoryText } from "./format";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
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
  input: StyleProp<TextStyle>;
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

function MemoryEditor({
  entry,
  styles,
  theme,
  busy,
  onSave,
  onCancel,
}: {
  entry: PiMemoryEntry;
  styles: MemoryRowStyles;
  theme: MemoryTheme;
  busy: boolean;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(memoryText(entry));
  const unchanged = value.trim() === memoryText(entry).trim();
  return (
    <View style={{ gap: 6 }}>
      <TextInput
        accessibilityLabel={`Edit text of ${entry.id}`}
        value={value}
        onChangeText={setValue}
        multiline
        maxLength={8000}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, { minHeight: 72, textAlignVertical: "top" }]}
      />
      <View style={styles.actions}>
        <ActionButton
          styles={styles}
          theme={theme}
          icon="Check"
          label="Save"
          accessibilityLabel={`Save ${entry.id}`}
          disabled={busy || !value.trim() || unchanged}
          onPress={() => onSave(value)}
        />
        <ActionButton
          styles={styles}
          theme={theme}
          icon="X"
          label="Cancel"
          accessibilityLabel={`Cancel editing ${entry.id}`}
          disabled={false}
          onPress={onCancel}
        />
      </View>
    </View>
  );
}

export function ChangeRow({
  entry,
  styles,
  theme,
  busy,
  onAccept,
  onReject,
  onEdit,
}: {
  entry: PiMemoryEntry;
  styles: MemoryRowStyles;
  theme: MemoryTheme;
  busy: boolean;
  onAccept: () => void;
  onReject: () => void;
  onEdit: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <View style={styles.reviewItem}>
        <MemoryEditor
          entry={entry}
          styles={styles}
          theme={theme}
          busy={busy}
          onSave={(value) => {
            setEditing(false);
            onEdit(value);
          }}
          onCancel={() => setEditing(false)}
        />
      </View>
    );
  }
  return (
    <View style={styles.reviewItem}>
      <Text style={styles.entryTitle} selectable>
        {memoryText(entry)}
      </Text>
      <Text style={styles.meta}>{memoryMeta(entry)}</Text>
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
        <ActionButton
          styles={styles}
          theme={theme}
          icon="Pencil"
          label="Edit"
          accessibilityLabel={`Edit ${entry.id}`}
          disabled={busy}
          onPress={() => setEditing(true)}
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
  onEdit,
}: {
  entry: PiMemoryEntry;
  styles: MemoryRowStyles;
  theme: MemoryTheme;
  busy: boolean;
  onForget: () => void;
  onEdit: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const detail = memoryDetail(entry);
  if (editing) {
    return (
      <View style={[styles.entry, styles.expanded]}>
        {detail ? (
          <Text style={styles.meta} selectable>
            {detail}
          </Text>
        ) : null}
        <MemoryEditor
          entry={entry}
          styles={styles}
          theme={theme}
          busy={busy}
          onSave={(value) => {
            setEditing(false);
            onEdit(value);
          }}
          onCancel={() => setEditing(false)}
        />
      </View>
    );
  }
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
          <Text style={styles.entryTitle} numberOfLines={open ? undefined : 2}>
            {memoryText(entry)}
          </Text>
          <Text style={styles.meta}>{memoryMeta(entry)}</Text>
        </View>
      </Pressable>
      {open ? (
        <View style={styles.expanded}>
          {detail ? (
            <Text style={styles.meta} selectable>
              {detail}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <ActionButton
              styles={styles}
              theme={theme}
              icon="Pencil"
              label="Edit"
              accessibilityLabel={`Edit ${entry.id}`}
              disabled={busy}
              onPress={() => setEditing(true)}
            />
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
