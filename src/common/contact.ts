// Keeps people from being moved to private contact, which the safety rules forbid.
export const CONTACT = /(https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.\w{2,}|(?:\+?\d[\s().-]?){8,}\d|\b(wa\.me|t\.me)\b)/i;
