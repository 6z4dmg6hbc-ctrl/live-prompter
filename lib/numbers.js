const ONES = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function readUnder100(words, index) {
  const word = words[index];
  if (word in ONES) return { value: ONES[word], next: index + 1 };
  if (word in TENS) {
    const next = words[index + 1];
    if (next in ONES && ONES[next] < 10) {
      return { value: TENS[word] + ONES[next], next: index + 2 };
    }
    return { value: TENS[word], next: index + 1 };
  }
  return null;
}

function readNumber(words, index) {
  let cursor = index;
  let value = 0;
  const first = readUnder100(words, cursor);
  if (words[cursor] === "hundred") {
    value = 100;
    cursor += 1;
  } else if (first && words[first.next] === "hundred") {
    value = first.value * 100;
    cursor = first.next + 1;
    const rest = readUnder100(words, cursor);
    if (rest) {
      value += rest.value;
      cursor = rest.next;
    }
  } else if (first) {
    value = first.value;
    cursor = first.next;
  } else {
    return null;
  }

  if (words[cursor] === "thousand") {
    value *= 1000;
    cursor += 1;
    const after = readUnder100(words, cursor);
    if (after && words[after.next] === "hundred") {
      const hundreds = readUnder100(words, cursor);
      value += hundreds.value * 100;
      cursor = hundreds.next + 1;
      const ones = readUnder100(words, cursor);
      if (ones) {
        value += ones.value;
        cursor = ones.next;
      }
    } else if (after) {
      value += after.value;
      cursor = after.next;
    }
  }

  if (cursor === index) return null;
  if (cursor === index + 1 && value < 10) return null;
  return { value, next: cursor };
}

export function expandNumberWords(text) {
  const parts = String(text || "").match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g);
  if (!parts) return "";
  const words = [];
  for (const part of parts) {
    if (/^[A-Za-z]+$/.test(part)) words.push(part.toLowerCase());
  }
  const digits = [];
  let index = 0;
  while (index < words.length) {
    const parsed = readNumber(words, index);
    if (parsed) {
      digits.push(String(parsed.value));
      index = parsed.next;
    } else {
      index += 1;
    }
  }
  if (!digits.length) return String(text || "");
  return `${text} ${digits.join(" ")}`;
}
