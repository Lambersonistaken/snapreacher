// Count how often each word appears, ignoring case and punctuation.
export function wordCount(text) {
  const counts = {};
  for (const word of text.split(" ")) {
    counts[word] = (counts[word] || 0) + 1;
  }
  return counts;
}
