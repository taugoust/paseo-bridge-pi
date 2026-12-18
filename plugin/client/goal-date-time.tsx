import { useState } from "react";
import { Text, View } from "react-native";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Metadata, NativeButton, type PresentationColors } from "./presentation";

const hours = Array.from({ length: 24 }, (_, hour) => hour);
const minutes = Array.from({ length: 12 }, (_, minute) => minute * 5);

export function GoalDateTime({
  label,
  value,
  onChange,
  colors,
  locked,
}: {
  label: string;
  value?: string | null;
  onChange(value: string | null): void;
  colors: PresentationColors;
  locked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(() => new Date());
  const year = date.getFullYear();
  const month = date.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  const weeks = Math.ceil((firstDay + days) / 7);
  const changeTime = (hour: number, minute: number) =>
    setDate(new Date(year, month, date.getDate(), hour, minute));
  const timeGrid = (
    name: string,
    values: number[],
    selected: number,
    columns: number,
    change: (value: number) => void,
  ) => (
    <View testID={`goal-date-${name.toLowerCase()}`} style={{ gap: 2 }}>
      <Metadata colors={colors}>{name}</Metadata>
      {Array.from({ length: values.length / columns }, (_, row) => (
        <View key={row} style={{ flexDirection: "row", gap: 2 }}>
          {values.slice(row * columns, (row + 1) * columns).map((value) => (
            <NativeButton
              key={value}
              colors={colors}
              label={String(value).padStart(2, "0")}
              primary={value === selected}
              disabled={locked}
              style={{ flex: 1, minHeight: 36, paddingHorizontal: 0 }}
              onPress={() => change(value)}
            />
          ))}
        </View>
      ))}
    </View>
  );
  return (
    <View style={{ gap: 6 }}>
      <Metadata colors={colors}>{label}</Metadata>
      <NativeButton
        colors={colors}
        label={
          value ? `${label}: ${new Date(value).toLocaleString()}` : `Set ${label.toLowerCase()}`
        }
        disabled={locked}
        style={{ minHeight: 44 }}
        onPress={() => {
          const initial = value ? new Date(value) : new Date();
          initial.setSeconds(0, 0);
          setDate(initial);
          setOpen(true);
        }}
      />
      <NativeButton
        colors={colors}
        label={`Clear ${label.toLowerCase()}`}
        disabled={locked || !value}
        onPress={() => onChange(null)}
      />
      {open ? (
        <Modal title={label} open={open} onOpenChange={setOpen}>
          <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <NativeButton
                  colors={colors}
                  label="Previous month"
                  disabled={locked}
                  style={{ flex: 1, minHeight: 44 }}
                  onPress={() =>
                    setDate(new Date(year, month - 1, 1, date.getHours(), date.getMinutes()))
                  }
                />
                <Text style={{ color: colors.foreground, flex: 1, textAlign: "center" }}>
                  {date.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
                </Text>
                <NativeButton
                  colors={colors}
                  label="Next month"
                  disabled={locked}
                  style={{ flex: 1, minHeight: 44 }}
                  onPress={() =>
                    setDate(new Date(year, month + 1, 1, date.getHours(), date.getMinutes()))
                  }
                />
              </View>
              <View style={{ flexDirection: "row" }}>
                {Array.from({ length: 7 }, (_, day) => (
                  <Text
                    key={day}
                    style={{ color: colors.foregroundMuted, flex: 1, textAlign: "center" }}
                  >
                    {new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: "short" })}
                  </Text>
                ))}
              </View>
              <View testID="goal-date-calendar" style={{ gap: 2 }}>
                {Array.from({ length: weeks }, (_, week) => (
                  <View key={week} style={{ flexDirection: "row", gap: 2 }}>
                    {Array.from({ length: 7 }, (_, weekday) => {
                      const day = week * 7 + weekday - firstDay + 1;
                      return day < 1 || day > days ? (
                        <View key={weekday} style={{ flex: 1 }} />
                      ) : (
                        <NativeButton
                          key={weekday}
                          colors={colors}
                          label={String(day)}
                          primary={day === date.getDate()}
                          disabled={locked}
                          style={{ flex: 1, minHeight: 36, paddingHorizontal: 0 }}
                          onPress={() =>
                            setDate(new Date(year, month, day, date.getHours(), date.getMinutes()))
                          }
                        />
                      );
                    })}
                  </View>
                ))}
              </View>
              {timeGrid("Hour", hours, date.getHours(), 6, (hour) =>
                changeTime(hour, date.getMinutes()),
              )}
              {timeGrid("Minute", minutes, date.getMinutes(), 4, (minute) =>
                changeTime(date.getHours(), minute),
              )}
              <NativeButton
                colors={colors}
                label="Set date"
                primary
                disabled={locked}
                onPress={() => {
                  onChange(date.toISOString());
                  setOpen(false);
                }}
              />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}
