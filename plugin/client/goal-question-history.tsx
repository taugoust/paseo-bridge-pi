import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import type { goalQuestionHistoryEventSchema } from "../shared/workflows";
import { Metadata, type PresentationColors } from "./presentation";
import { GoalButton, useGoalText } from "./goal-language";

type HistoryEvent = z.infer<typeof goalQuestionHistoryEventSchema>;
const paths = {
  questionnaire: "Questionnaire",
  guidance: "Guidance",
  legacy: "Legacy notification",
};
const kinds = { asked: "Asked", routed: "Routed", answered: "Answered" };
const actors = { agent: "Agent", user: "User", unattributed: "Unattributed" };
const routes = {
  parent: "To parent",
  escalated: "Escalated",
  user: "To user",
  unattributed: "Route unattributed",
};

/** An append-only producer log, not an inbox or an alternate answer surface. */
export function GoalQuestionHistory({
  colors,
  events,
}: {
  colors: PresentationColors;
  events: HistoryEvent[];
}) {
  const { t, locale } = useGoalText();
  const [limit, setLimit] = useState(20);
  if (!events.length) return null;
  return (
    <View style={{ gap: 16 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
        {t("Persisted question history (read-only)")}
      </Text>
      {[...events]
        .reverse()
        .slice(0, limit)
        .map((event) => (
          <View key={event.id} style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {[t(kinds[event.kind]), t(paths[event.path]), t(routes[event.route])].join(" · ")}
            </Text>
            <Text
              selectable
              accessibilityLabel={new Date(event.at).toLocaleString(locale)}
              style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}
            >
              {new Date(event.at).toLocaleString(locale)}
            </Text>
            <Text
              selectable
              style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}
            >
              {[
                t(actors[event.actor.kind]),
                event.actor.sessionId && t("Session: {{id}}", { id: event.actor.sessionId }),
                event.actor.childId && t("Worker: {{id}}", { id: event.actor.childId }),
                event.actor.workerEpoch &&
                  t("Worker epoch: {{id}}", { id: event.actor.workerEpoch }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <Text selectable style={{ color: colors.foreground, fontSize: 14, lineHeight: 20 }}>
              {event.text}
            </Text>
            {event.questionId ? (
              <Metadata colors={colors}>{t("Question: {{id}}", { id: event.questionId })}</Metadata>
            ) : null}
            {event.relatedQuestionId ? (
              <Metadata colors={colors}>
                {t("Related question: {{id}}", { id: event.relatedQuestionId })}
              </Metadata>
            ) : null}
          </View>
        ))}
      {events.length > limit ? (
        <GoalButton
          colors={colors}
          label="Show older question events"
          onPress={() => setLimit(limit + 20)}
        />
      ) : null}
    </View>
  );
}
