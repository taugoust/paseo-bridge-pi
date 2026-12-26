import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  piMemoryRpc,
  type PiMemoryEntry,
  type PiMemoryRequest,
  type PiMemoryResponse,
} from "../shared/memory";
import { ChangeRow, MemoryRow } from "./change-row";
import {
  errorMessage,
  memoryActionRequest,
  memoryEditRequest,
  memorySearchRequest,
} from "./format";

export function memoryQueryKey(workspaceId: string) {
  return ["pi-memory", workspaceId] as const;
}

type Theme = PluginWorkspacePanelProps["theme"];

function useStyles(theme: Theme, compact: boolean) {
  const pad = compact ? 12 : 16;
  return useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      header: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: pad,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      headerBody: { flex: 1, gap: 2 },
      headerTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      iconButton: { padding: compact ? 10 : 6, borderRadius: 6 },
      content: { paddingBottom: pad },
      review: {
        marginHorizontal: pad,
        marginTop: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        paddingVertical: 4,
      },
      reviewTitle: {
        color: theme.colors.foreground,
        fontSize: 13,
        fontWeight: "600" as const,
        paddingHorizontal: compact ? 10 : 12,
        paddingTop: 8,
      },
      reviewItem: {
        paddingHorizontal: compact ? 10 : 12,
        paddingVertical: 8,
        gap: 2,
      },
      reviewBody: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      chevron: { paddingTop: 2 },
      sectionTitle: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "600" as const,
        textTransform: "uppercase" as const,
        letterSpacing: 0.5,
        paddingHorizontal: pad,
        paddingTop: 14,
        paddingBottom: 4,
      },
      entry: { paddingHorizontal: pad, paddingVertical: 8, gap: 2 },
      entryHead: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 6 },
      entryHeadBody: { flex: 1, gap: 2 },
      entryTitle: {
        color: theme.colors.foreground,
        fontSize: 13,
        lineHeight: 18,
        fontWeight: "500" as const,
      },
      meta: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      expanded: { paddingLeft: 20, paddingTop: 4, gap: 6 },
      actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6, marginTop: 4 },
      button: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: compact ? 10 : 8,
        paddingVertical: compact ? 7 : 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      buttonText: { color: theme.colors.foreground, fontSize: 12 },
      dangerText: { color: theme.colors.statusDanger, fontSize: 12 },
      input: {
        color: theme.colors.foreground,
        fontSize: 13,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 6,
        paddingHorizontal: 8,
        paddingVertical: compact ? 8 : 6,
        backgroundColor: theme.colors.surface1,
      },
      search: { flexDirection: "row" as const, gap: 8, padding: pad },
      error: { color: theme.colors.statusDanger, fontSize: 13, padding: pad },
      notice: { color: theme.colors.foregroundMuted, fontSize: 12, padding: pad },
      empty: { color: theme.colors.foregroundMuted, fontSize: 13, padding: pad },
    }),
    [theme, compact, pad],
  );
}

type Styles = ReturnType<typeof useStyles>;

function SectionTitle({ styles, children }: { styles: Styles; children: string }) {
  return (
    <Text style={styles.sectionTitle} accessibilityRole="header">
      {children}
    </Text>
  );
}

function snapshotRequest(workspaceId: string, request: PiMemoryRequest) {
  return { workspaceId, request };
}

export function MemoryPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const styles = useStyles(theme, layout.compact);
  const call = useRpc(piMemoryRpc);
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PiMemoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeWorkspace = useRef(workspaceId);
  activeWorkspace.current = workspaceId;
  useEffect(() => {
    setQuery("");
    setResults(null);
    setError(null);
  }, [workspaceId]);
  const memoryQuery = useQuery({
    queryKey: memoryQueryKey(workspaceId),
    queryFn: () => call(snapshotRequest(workspaceId, { kind: "list" })),
  });

  const invalidate = async (scope: string = workspaceId) => {
    await queryClient.invalidateQueries({ queryKey: memoryQueryKey(scope) });
  };
  const refreshSearchResults = async () => {
    const term = query.trim();
    if (results === null || !term) return;
    try {
      const response = await call(snapshotRequest(workspaceId, memorySearchRequest(term)));
      setResults(response.results ?? []);
      if (response.state === "unavailable") {
        setError(response.message ?? "Memory is unavailable.");
      }
    } catch (cause) {
      setError(errorMessage(cause, "Could not refresh search results."));
      setResults(null);
    }
  };
  const refresh = async () => {
    setError(null);
    await memoryQuery.refetch();
    await refreshSearchResults();
  };
  const action = useMutation({
    mutationFn: ({ request, scope }: { request: PiMemoryRequest; scope: string }) =>
      call(snapshotRequest(scope, request)),
    onSuccess: async (response: PiMemoryResponse, variables) => {
      if (variables.scope !== activeWorkspace.current) return;
      setError(null);
      if (response.state === "ready") {
        queryClient.setQueryData(memoryQueryKey(variables.scope), response);
      }
      await invalidate(variables.scope);
      await refreshSearchResults();
    },
    onError: async (cause, variables) => {
      await invalidate(variables.scope);
      if (variables.scope !== activeWorkspace.current) return;
      setError(errorMessage(cause, "Could not update memory."));
      await refreshSearchResults();
    },
  });
  const search = useMutation({
    mutationFn: ({ term, scope }: { term: string; scope: string }) =>
      call(snapshotRequest(scope, memorySearchRequest(term))),
    onSuccess: (response: PiMemoryResponse, variables) => {
      if (variables.scope !== activeWorkspace.current) return;
      setError(
        response.state === "unavailable" ? (response.message ?? "Memory is unavailable.") : null,
      );
      setResults(response.state === "ready" ? (response.results ?? []) : null);
    },
    onError: (cause, variables) => {
      if (variables.scope !== activeWorkspace.current) return;
      setError(errorMessage(cause, "Could not search memory."));
      setResults(null);
    },
  });

  const runSearch = () => {
    const term = query.trim();
    if (term) search.mutate({ term, scope: workspaceId });
  };
  const data = memoryQuery.data;
  const busy = action.isPending;
  const mutate = (request: PiMemoryRequest) => action.mutate({ request, scope: workspaceId });
  const forget = (entry: PiMemoryEntry) => mutate(memoryActionRequest("forget", entry));
  const accept = (entry: PiMemoryEntry) => mutate(memoryActionRequest("accept", entry));
  const reject = (entry: PiMemoryEntry) => mutate(memoryActionRequest("reject", entry));
  const edit = (entry: PiMemoryEntry, value: string) => mutate(memoryEditRequest(entry, value));
  const renderEntry = (entry: PiMemoryEntry) => (
    <MemoryRow
      key={`${entry.kind}:${entry.id}`}
      entry={entry}
      styles={styles}
      theme={theme}
      busy={busy}
      onForget={() => forget(entry)}
      onEdit={(value) => edit(entry, value)}
    />
  );

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.headerBody}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Session memory
          </Text>
          <Text style={styles.meta}>Pending changes, facts and lessons</Text>
        </View>
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Refresh Pi memory"
          onPress={() => void refresh()}
          style={styles.iconButton}
        >
          <Icon name="RefreshCw" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {memoryQuery.isError ? (
        <Text style={styles.error}>
          {errorMessage(memoryQuery.error, "Could not load Pi memory.")}
        </Text>
      ) : memoryQuery.isPending || !data ? (
        <Loading />
      ) : data.state === "unavailable" ? (
        <Text style={styles.notice}>{data.message ?? "Pi memory is unavailable."}</Text>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {data.pending.length ? (
            <View style={styles.review}>
              <Text style={styles.reviewTitle} accessibilityRole="header">
                Review
              </Text>
              {data.pending.map((entry) => (
                <ChangeRow
                  key={`${entry.kind}:${entry.id}`}
                  entry={entry}
                  styles={styles}
                  theme={theme}
                  busy={busy}
                  onAccept={() => accept(entry)}
                  onEdit={(value) => edit(entry, value)}
                  onReject={() => reject(entry)}
                />
              ))}
            </View>
          ) : null}
          {data.facts.length ? (
            <>
              <SectionTitle styles={styles}>Facts</SectionTitle>
              {data.facts.map(renderEntry)}
            </>
          ) : null}
          {data.lessons.length ? (
            <>
              <SectionTitle styles={styles}>Lessons</SectionTitle>
              {data.lessons.map(renderEntry)}
            </>
          ) : null}
          {!data.pending.length && !data.facts.length && !data.lessons.length ? (
            <Text style={styles.empty}>Nothing saved yet.</Text>
          ) : null}
          <SectionTitle styles={styles}>Search</SectionTitle>
          <View style={styles.search}>
            <TextInput
              accessibilityLabel="Search memory"
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={runSearch}
              placeholder="Search facts and lessons"
              placeholderTextColor={theme.colors.foregroundMuted}
              returnKeyType="search"
              style={[styles.input, { flex: 1 }]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Search memory"
              accessibilityState={{ disabled: !query.trim() || search.isPending }}
              disabled={!query.trim() || search.isPending}
              onPress={runSearch}
              style={[styles.button, !query.trim() || search.isPending ? { opacity: 0.5 } : null]}
            >
              <Icon name="Search" size={12} color={theme.colors.foreground} />
              <Text style={styles.buttonText}>Search</Text>
            </Pressable>
          </View>
          {results?.map(renderEntry)}
          {results && results.length === 0 ? (
            <Text style={styles.empty}>No matching facts or lessons.</Text>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}
