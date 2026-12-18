import { useState } from "react";
import { Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/react-native";
import { Metadata, NativeButton, type PresentationColors } from "./presentation";
import { GoalButton } from "./goal-language";
import type { GoalManagement } from "../shared/goal-management";

type Choice = { id: string; text: string };
export function GoalManagementFields({
  value,
  onChange,
  choices,
  colors,
  locked,
}: {
  value: GoalManagement;
  onChange(value: GoalManagement): void;
  choices: Choice[];
  colors: PresentationColors;
  locked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState((value.repos ?? []).join("\n"));
  const set = (change: Partial<GoalManagement>) => onChange(change);
  const inputStyle = {
    color: colors.foreground,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    backgroundColor: colors.surface2,
  };
  const field = (
    label: string,
    text: string,
    change: (value: string) => void,
    multiline = false,
  ) => (
    <View style={{ gap: 6 }}>
      <Metadata colors={colors}>{label}</Metadata>
      <TextInput
        accessibilityLabel={label}
        value={text}
        onChangeText={change}
        multiline={multiline}
        editable={!locked}
        style={inputStyle}
      />
    </View>
  );
  return (
    <View style={{ gap: 10 }}>
      <GoalButton
        colors={colors}
        label={open ? "Hide management" : "Management"}
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <View style={{ gap: 12 }}>
          {field(
            "Repositories, one path per line",
            repos,
            (text) => {
              setRepos(text);
              set({
                repos: text
                  .split("\n")
                  .map((line) => line.trim())
                  .filter(Boolean),
              });
            },
            true,
          )}
          <Metadata colors={colors}>Priority</Metadata>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {([null, "H", "M", "L"] as const).map((priority) => (
              <GoalButton
                key={priority ?? "none"}
                colors={colors}
                disabled={locked}
                label={`${value.priority === priority ? "✓ " : ""}${priority ?? "None"}`}
                onPress={() => set({ priority })}
              />
            ))}
          </View>
          <Metadata colors={colors}>Dependencies</Metadata>
          {choices.map((goal) => {
            const selected = value.depends?.includes(goal.id) === true;
            return (
              <NativeButton
                key={goal.id}
                colors={colors}
                disabled={locked}
                label={`${selected ? "✓ " : ""}${goal.text} · ${goal.id.slice(0, 8)}`}
                onPress={() =>
                  set({
                    depends: selected
                      ? value.depends!.filter((id) => id !== goal.id)
                      : [...(value.depends ?? []), goal.id],
                  })
                }
              />
            );
          })}
          {field("Wait until, ISO 8601", value.wait ?? "", (text) => set({ wait: text || null }))}
          {field("Scheduled start, ISO 8601", value.scheduled ?? "", (text) =>
            set({ scheduled: text || null }),
          )}
          {field("Linked issue", value.linkedIssue ?? "", (text) =>
            set({ linkedIssue: text || null }),
          )}
          <Metadata colors={colors}>
            pi-auto is a stored preference. It does not change Goal execution yet.
          </Metadata>
          <GoalButton
            colors={colors}
            disabled={locked}
            label={value.piAuto ? "Clear pi-auto preference" : "Store pi-auto preference"}
            onPress={() => set({ piAuto: !value.piAuto })}
          />
        </View>
      ) : null}
    </View>
  );
}

export function GoalManagementDetails({
  value,
  choices,
  colors,
  queued,
}: {
  value?: GoalManagement;
  choices: Choice[];
  colors: PresentationColors;
  queued?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!value) return null;
  const names = new Map(choices.map((goal) => [goal.id, goal.text]));
  const facts = [
    ...(value.repos ?? []).map((repo) => `Repository ${repo}`),
    ...(value.priority ? [`Priority ${value.priority}`] : []),
    ...(value.depends ?? []).map((id) => `Depends on ${names.get(id) ?? id}`),
    ...(value.wait ? [`Wait until ${value.wait}`] : []),
    ...(value.scheduled ? [`Scheduled ${value.scheduled}`] : []),
    ...(value.linkedIssue ? [`Issue ${value.linkedIssue}`] : []),
    `pi-auto preference ${value.piAuto ? "on" : "off"}. Not applied to runs yet.`,
  ];
  return (
    <View style={{ gap: 6 }}>
      {queued ? (
        <Text style={{ color: colors.foreground }}>Start authorized. Waiting until ready.</Text>
      ) : null}
      <GoalButton
        colors={colors}
        label={open ? "Hide management" : "Management"}
        onPress={() => setOpen(!open)}
      />
      {open
        ? facts.map((fact) => (
            <Metadata key={fact} colors={colors}>
              {fact}
            </Metadata>
          ))
        : null}
    </View>
  );
}
