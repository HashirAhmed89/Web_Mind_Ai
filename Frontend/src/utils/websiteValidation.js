const httpUrlPattern = /^https?:\/\//i;

export function validateWebsiteUrl(value) {
  const trimmedUrl = value.trim();

  if (!trimmedUrl) {
    return "Enter a website URL.";
  }

  if (!httpUrlPattern.test(trimmedUrl)) {
    return "Use a URL that begins with http:// or https://.";
  }

  let parsedUrl;

  try {
    parsedUrl = new URL(trimmedUrl);
  } catch {
    return "Enter a valid web address, such as https://example.com.";
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    return "Only HTTP and HTTPS websites are allowed.";
  }

  if (!parsedUrl.hostname) {
    return "Enter a valid web address, such as https://example.com.";
  }

  if (parsedUrl.username || parsedUrl.password) {
    return "Remove any username or password from the website URL.";
  }

  return "";
}

export function normalizeWebsiteUrl(value) {
  const parsedUrl = new URL(value.trim());
  parsedUrl.hash = "";

  if (parsedUrl.pathname !== "/") {
    parsedUrl.pathname = parsedUrl.pathname.replace(/\/+$/, "");
  }

  return parsedUrl.href;
}

export function getWebsiteName(value) {
  const hostname = new URL(value.trim()).hostname.replace(/^www\./i, "");
  const label = hostname.split(".")[0].replace(/[-_]+/g, " ");
  const words = label.split(" ").filter(Boolean);

  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
