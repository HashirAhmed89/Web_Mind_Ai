function timestampDaysAgo(days, hour = 12) {
  const date = new Date();
  date.setHours(hour, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

function message(id, role, content, timestamp) {
  return { id, role, content, timestamp };
}

export const conversationPreview = [
  {
    id: "sample-conversation-books",
    title: "Questions about the catalog",
    websiteId: "https://books.toscrape.com/",
    websiteName: "Books to Scrape",
    createdAt: timestampDaysAgo(0, 9),
    updatedAt: timestampDaysAgo(0, 9),
    messages: [
      message(
        "books-user-1",
        "user",
        "Where should I look for a title?",
        timestampDaysAgo(0, 9),
      ),
      message(
        "books-assistant-1",
        "assistant",
        "Temporary demo response only. No website content was analyzed.",
        timestampDaysAgo(0, 9),
      ),
    ],
  },
  {
    id: "sample-conversation-mdn",
    title: "Finding a CSS reference",
    websiteId: "https://developer.mozilla.org/",
    websiteName: "MDN Web Docs",
    createdAt: timestampDaysAgo(1, 14),
    updatedAt: timestampDaysAgo(1, 14),
    messages: [
      message(
        "mdn-user-1",
        "user",
        "How can I look up a CSS property?",
        timestampDaysAgo(1, 14),
      ),
      message(
        "mdn-assistant-1",
        "assistant",
        "Temporary demo response only. No website content was analyzed.",
        timestampDaysAgo(1, 14),
      ),
    ],
  },
  {
    id: "sample-conversation-example",
    title: "A quick site overview",
    websiteId: "https://example.com/",
    websiteName: "Example Domain",
    createdAt: timestampDaysAgo(4, 11),
    updatedAt: timestampDaysAgo(4, 11),
    messages: [
      message(
        "example-user-1",
        "user",
        "Can you summarize this site?",
        timestampDaysAgo(4, 11),
      ),
      message(
        "example-assistant-1",
        "assistant",
        "Temporary demo response only. No website content was analyzed.",
        timestampDaysAgo(4, 11),
      ),
    ],
  },
  {
    id: "sample-conversation-iana",
    title: "Organizing workspace questions",
    websiteId: "https://www.iana.org/domains/reserved",
    websiteName: "IANA Reserved Domains",
    createdAt: timestampDaysAgo(12, 16),
    updatedAt: timestampDaysAgo(12, 16),
    messages: [
      message(
        "iana-user-1",
        "user",
        "Which site did I connect to this workspace?",
        timestampDaysAgo(12, 16),
      ),
      message(
        "iana-assistant-1",
        "assistant",
        "Temporary demo response only. No website content was analyzed.",
        timestampDaysAgo(12, 16),
      ),
    ],
  },
];
