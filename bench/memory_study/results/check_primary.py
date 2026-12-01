"""Independent audit of the 512-token LoCoMo result. Python 3.9+, stdlib only."""

import argparse
import gzip
import itertools
import json
import math
import statistics
from collections import Counter, defaultdict
from fractions import Fraction


def exact_percentile_interval(deltas):
    """Percentiles of every ordered cluster bootstrap, with integer multiplicities."""
    n = len(deltas)
    scale = math.lcm(*(v.denominator for v in deltas))
    values = [int(v * scale) for v in deltas]
    sums = Counter({0: 1})
    for _ in range(n):
        following = Counter()
        for subtotal, frequency in sums.items():
            for value in values:
                following[subtotal + value] += frequency
        sums = following

    def quantile(probability):
        position = math.ceil(probability * n**n)
        cumulative = 0
        for subtotal, frequency in sorted(sums.items()):
            cumulative += frequency
            if cumulative >= position:
                return subtotal / (n * scale)
        raise ValueError('empty bootstrap distribution')

    return [quantile(Fraction(1, 40)), quantile(Fraction(39, 40))]


def audit(path):
    paired = defaultdict(dict)
    counts = defaultdict(lambda: defaultdict(Counter))
    with gzip.open(path, 'rt', encoding='utf-8') as source:
        for line in source:
            r = json.loads(line)
            if (r['corpus'], r['split'], r['budget'], r['answerable']) != ('locomo', 'test', 512, True):
                continue
            method = r['method']
            for field in ('complete', 'citationLocalized', 'surface'):
                counter = counts[method][field]
                value = r[field]
                if value is not None:
                    if value not in (0, 1):
                        raise ValueError(f'invalid {field}')
                    counter[value] += 1
            if method in ('forgekit', 'bm25'):
                row = paired[(r['cluster'], r['question'])]
                if method in row or r['complete'] not in (0, 1):
                    raise ValueError('duplicate or non-binary primary trial')
                row[method] = r['complete']

    clusters = defaultdict(list)
    macro_rates = defaultdict(lambda: defaultdict(list))
    discordance = Counter()
    for (cluster, _), pair in paired.items():
        for method, complete in pair.items():
            macro_rates[method][cluster].append(complete)
        difference = pair['forgekit'] - pair['bm25']
        clusters[cluster].append(difference)
        discordance[difference] += 1
    if len(clusters) != 10 or len(paired) != 146:
        raise ValueError('expected all ten dialogues and 146 paired answerable questions')
    deltas = [Fraction(sum(answers), len(answers)) for answers in clusters.values()]
    mean = statistics.mean(deltas)
    nonzero = [d for d in deltas if d]
    extreme = sum(
        abs(sum(s * d for s, d in zip(signs, nonzero))) >= abs(sum(deltas))
        for signs in itertools.product((-1, 1), repeat=len(nonzero))
    )
    flips = 2**len(nonzero)
    # Quantile of Student's t distribution at .975 for nine degrees of freedom.
    t_critical = 2.2621571628540993
    half_width = t_critical * statistics.stdev(deltas) / math.sqrt(10)
    return {
        'answerable': len(paired),
        'dialogues': len(clusters),
        'macro_complete': {m: statistics.mean(statistics.mean(c) for c in groups.values())
                           for m, groups in macro_rates.items()},
        'macro_difference': float(mean),
        'micro_difference': (discordance[1] - discordance[-1]) / len(paired),
        'discordance': {'forgekit_only': discordance[1], 'bm25_only': discordance[-1], 'ties': discordance[0]},
        'zero_null_sign_flip': {'extreme': extreme, 'permutations': flips, 'p': extreme / flips},
        'post_hoc_checks': {
            'ordered_bootstrap_resamples': len(deltas)**len(deltas),
            'exact_cluster_bootstrap_percentile_95': exact_percentile_interval(deltas),
            'paired_t95_df9': [float(mean) - half_width, float(mean) + half_width],
        },
        'counts_by_method': {
            method: {field: {'hits': c[1], 'eligible': sum(c.values())} for field, c in fields.items()}
            for method, fields in sorted(counts.items())
        },
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('trials', help='path to trials.jsonl.gz')
    print(json.dumps(audit(parser.parse_args().trials), indent=2))
