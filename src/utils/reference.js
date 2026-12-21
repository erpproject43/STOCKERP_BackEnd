import { ReferenceSequence } from "../models/index.js";

export async function nextReference(companyId, prefix, session) {
  const year = new Date().getFullYear();
  const key = `${prefix}-${year}`;
  const sequence = await ReferenceSequence.findOneAndUpdate(
    { companyId, key },
    { $inc: { value: 1 }, $setOnInsert: { companyId, key } },
    { returnDocument: "after", upsert: true, session },
  );
  return `${prefix}-${year}-${String(sequence.value).padStart(5, "0")}`;
}
