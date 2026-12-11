function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\s，。！？、,.!?-]/g, '');
}

export function findDestinations(transcript, places) {
  const spoken = normalize(transcript);
  if (!spoken) return [];
  const matches = [];
  for (const place of places) {
    const names = [place.name, place.sign, place.address, ...(place.aliases ?? [])].filter(Boolean).map(normalize);
    for (const name of names) {
      const from = spoken.indexOf(name);
      if (name && from >= 0) matches.push({ place, from, to: from + name.length });
    }
  }
  const distinct = matches.filter(match => !matches.some(other => other.from <= match.from && other.to >= match.to
    && other.to - other.from > match.to - match.from));
  return [...new Set(distinct.map(match => match.place))];
}

export async function interpretDestination(transcript, places) {
  if (typeof LanguageModel === 'undefined' || !places.length) return null;
  const known = places.map(({ id, name, address, aliases }) => ({ id, name, address, aliases }));
  let model;
  let timer;
  try {
    // Cover session creation as well as inference. Dispose even if creation finishes late.
    let expired = false;
    const request = (async () => {
      model = await LanguageModel.create();
      if (expired) {
        model.destroy();
        model = null;
        return null;
      }
      return model.prompt([
        { role: 'system', content: '从地点清单匹配用户明确表达的目的地。可以识别同音误识别或简称。多处匹配、仅有方位或用户未明确时输出 null。只返回匹配地点的 id 或 null，不要解释。' },
        { role: 'user', content: JSON.stringify({ utterance: transcript.slice(0, 100), places: known }) }
      ]);
    })();
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        expired = true;
        resolve(null);
      }, 4500);
    });
    const id = (await Promise.race([request, deadline]))?.trim();
    return places.find(place => place.id === id) ?? null;
  } catch {
    return null;
  } finally {
    if (timer != null) clearTimeout(timer);
    model?.destroy();
  }
}
