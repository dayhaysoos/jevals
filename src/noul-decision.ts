/** Always judge with the Run's saved threshold, before rounding for display. */
export function predictsYes(probability: number, threshold: number) {
  return probability >= threshold;
}

function percent(value: number, digits: number) {
  return `${digits ? Number((value * 100).toFixed(digits)) : Math.round(value * 100)}%`;
}

/** Use the usual whole percentages unless they would hide which side of
 * the threshold the answer fell on. Bound the width for very close calls. */
export function noulDecision(probability: number | null, threshold: number) {
  if (probability === null)
    return {
      prediction: "Unavailable",
      yes: "—",
      no: "—",
      threshold: percent(threshold, 0),
      decimal: "—",
    };
  let digits = 0;
  const indistinguishable = () =>
    probability !== threshold &&
    percent(probability, digits) === percent(threshold, digits);
  while (digits < 6 && indistinguishable()) digits++;
  const showDirection = indistinguishable();
  const above = predictsYes(probability, threshold);
  const rounded = probability.toFixed(3);
  const decimal =
    Math.sign(Number(rounded) - threshold) ===
    Math.sign(probability - threshold)
      ? rounded
      : String(probability);
  const yes = percent(probability, digits),
    no = percent(1 - probability, digits);
  return {
    prediction: above ? "Yes" : "No",
    yes: showDirection ? `just ${above ? "above" : "below"} ${yes}` : yes,
    no: showDirection ? `just ${above ? "below" : "above"} ${no}` : no,
    threshold: percent(threshold, digits),
    decimal,
  };
}
