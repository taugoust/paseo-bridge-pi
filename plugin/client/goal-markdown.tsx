import { useState } from "react";
import { View } from "react-native";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { PressableRow } from "./goal-ticket-ui";
import { Metadata, type PresentationColors } from "./presentation";
import { useGoalText } from "./goal-language";

// Paseo's Markdown body text sits on a 21px line (15px content font × 1.4).
const MARKDOWN_LINE = 21;

/** Authored Markdown, clipped to a few lines until the reader asks for the rest. */
export function ClampedMarkdown({
  text,
  lines,
  open,
  onToggle,
  colors,
}: {
  text: string;
  lines: number;
  open: boolean;
  onToggle(): void;
  colors: PresentationColors;
}) {
  const { t } = useGoalText();
  const [height, setHeight] = useState(0);
  const clamp = lines * MARKDOWN_LINE;
  return (
    <View style={{ gap: 4 }}>
      <View style={open ? undefined : { maxHeight: clamp, overflow: "hidden" }}>
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <Markdown>{text}</Markdown>
        </View>
      </View>
      {height > clamp ? (
        <PressableRow
          colors={colors}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          onPress={onToggle}
          style={{ alignSelf: "flex-start", paddingVertical: 4, borderRadius: 6 }}
        >
          <Metadata colors={colors}>{t(open ? "Show less" : "Show more")}</Metadata>
        </PressableRow>
      ) : null}
    </View>
  );
}

/** One readable line of Markdown for a clamped preview: markers go, their text stays. */
export function markdownPreview(text: string): string {
  return text
    .replace(/^```.*$/gm, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)(.+?)\1/g, "$2")
    .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}
