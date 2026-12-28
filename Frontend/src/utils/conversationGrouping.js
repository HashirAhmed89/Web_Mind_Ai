const groupLabels = [
  "Today",
  "Yesterday",
  "Previous 7 Days",
  "Older",
];

export function groupConversationsByDate(conversations, now = new Date()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - 7);
  const groups = new Map(groupLabels.map((label) => [label, []]));

  const sortedConversations = [...conversations].sort(
    (first, second) =>
      new Date(second.updatedAt).getTime() -
      new Date(first.updatedAt).getTime(),
  );

  sortedConversations.forEach((conversation) => {
    const updatedAt = new Date(conversation.updatedAt);

    if (Number.isNaN(updatedAt.getTime())) {
      throw new Error(
        `Conversation ${conversation.id} has an invalid update timestamp.`,
      );
    }

    let label = "Older";
    if (updatedAt >= today) {
      label = "Today";
    } else if (updatedAt >= yesterday) {
      label = "Yesterday";
    } else if (updatedAt >= weekStart) {
      label = "Previous 7 Days";
    }

    groups.get(label).push(conversation);
  });

  return groupLabels
    .map((label) => ({ label, conversations: groups.get(label) }))
    .filter((group) => group.conversations.length > 0);
}
