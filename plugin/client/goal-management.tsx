import { useState } from "react";
import { Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/react-native";
import { Combobox } from "@getpaseo/plugin/client/ui";
import { GoalDateTime } from "./goal-date-time";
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
  const toggleDependency = (id: string) =>
    set({
      depends: value.depends?.includes(id)
        ? value.depends.filter((dependency) => dependency !== id)
        : [...(value.depends ?? []), id],
    });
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
          <Combobox
            title="Dependencies"
            icon="GitBranch"
            value={null}
            disabled={locked}
            search={async ({ query }) =>
              choices
                .filter((goal) =>
                  `${goal.text} ${goal.id}`.toLowerCase().includes(query.trim().toLowerCase()),
                )
                .map((goal) => ({
                  id: goal.id,
                  label: `${value.depends?.includes(goal.id) ? "✓ " : ""}${goal.text}`,
                  description: goal.id.slice(0, 8),
                }))
            }
            onSelect={({ item }) => toggleDependency(item.id)}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {(value.depends ?? []).map((id) => (
              <NativeButton
                key={id}
                colors={colors}
                disabled={locked}
                style={{ maxWidth: "100%", minHeight: 44, borderRadius: 20 }}
                label={`Remove ${choices.find((goal) => goal.id === id)?.text ?? id} · ${id.slice(0, 8)} ×`}
                onPress={() => toggleDependency(id)}
              />
            ))}
          </View>
          <GoalDateTime
            label="Wait until"
            value={value.wait}
            onChange={(wait) => set({ wait })}
            colors={colors}
            locked={locked}
          />
          <GoalDateTime
            label="Scheduled start"
            value={value.scheduled}
            onChange={(scheduled) => set({ scheduled })}
            colors={colors}
            locked={locked}
          />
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
