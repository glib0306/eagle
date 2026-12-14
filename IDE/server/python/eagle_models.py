# -*- coding: utf-8 -*-
"""Eagle model worker (Python 3.7, standard library only): trains, evaluates and runs prediction models for
Eagle Engine's model registry. Eagle Engine starts it as a separate process and talks to it in JSON lines:

    request   {"id": 1, "op": "hello" | "train" | "predict" | "evaluate", ...}
    response  {"id": 1, "ok": true, "result": {...}}   or   {"id": 1, "ok": false, "error": "..."}

Built-in models (pure Python, nothing to install):
    linear    regression: ridge least squares on standardised features      metrics mae, rmse, r2
    logistic  two-class classification: L2 logistic regression             metrics accuracy, precision, recall, f1
    zscore    anomaly detection: largest |z| of the features above a limit  metrics anomaly rate (+ precision, recall,
              f1 when a label column says which rows are real anomalies)
    tree      classification (two or more classes): CART decision tree    metrics accuracy, precision, recall, f1
    regtree   regression: CART regression tree                            metrics mae, rmse, r2
              Trees are explainable: every prediction carries the rule of its leaf (e.g. "temp > 61.5 and speed <= 120")
              and training reports how much each feature contributed (importance).

Model plugins live in EAGLE_MODEL_PLUGINS/<name>/ with plugin.json
    {"name": "...", "version": "1.0.0", "task": "regression" | "classification" | "anomaly",
     "entry": "model.py", "libs": ["lib"], "description": "..."}
and an entry module defining  train(rows, features, target, params) -> artifact  and  predict(artifact, rows, features)
-> list. The folders in "libs" (the plugin's own bundled libraries) are put on sys.path, so a plugin needs no internet.
"""
import io
import json
import math
import os
import random
import sys
import traceback
import importlib.util

PROTOCOL_OUT = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', newline='\n')
sys.stdout = sys.stderr  # anything a plugin prints goes to the log, never into the protocol
IN = io.TextIOWrapper(sys.stdin.buffer, encoding='utf-8')
PLUGIN_DIR = os.environ.get('EAGLE_MODEL_PLUGINS', '')
BUILTIN = {'linear': 'regression', 'logistic': 'classification', 'zscore': 'anomaly', 'tree': 'classification', 'regtree': 'regression'}


class ModelError(Exception):
    pass


def num(v):
    if v is None or v == '':
        return None
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def features_of(rows, features):
    """Feature vectors of the rows that have every feature; the indexes of the rows kept."""
    X, kept = [], []
    for i, r in enumerate(rows):
        x = [num(r.get(f)) for f in features]
        if any(v is None for v in x):
            continue
        X.append(x)
        kept.append(i)
    return X, kept


def scaler(X):
    n = len(X)
    k = len(X[0]) if X else 0
    mean = [sum(x[j] for x in X) / n for j in range(k)]
    std = []
    for j in range(k):
        var = sum((x[j] - mean[j]) ** 2 for x in X) / n
        std.append(math.sqrt(var) if var > 1e-24 else 1.0)
    return mean, std


def standardise(x, mean, std):
    return [(x[j] - mean[j]) / std[j] for j in range(len(x))]


def solve(A, b):
    """Gaussian elimination with partial pivoting."""
    n = len(A)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        if abs(M[p][c]) < 1e-12:
            raise ModelError('The features are linearly dependent; remove one or raise the regularisation')
        M[c], M[p] = M[p], M[c]
        for r in range(c + 1, n):
            f = M[r][c] / M[c][c]
            if f:
                for k in range(c, n + 1):
                    M[r][k] -= f * M[c][k]
    w = [0.0] * n
    for r in range(n - 1, -1, -1):
        w[r] = (M[r][n] - sum(M[r][k] * w[k] for k in range(r + 1, n))) / M[r][r]
    return w


def sigmoid(z):
    if z >= 0:
        return 1.0 / (1.0 + math.exp(-z))
    e = math.exp(z)
    return e / (1.0 + e)


# ---------------------------------------------------------------- built-in models
def train_linear(X, y, params):
    lam = float(params.get('lambda', 0.001))
    mean, std = scaler(X)
    Z = [[1.0] + standardise(x, mean, std) for x in X]
    k = len(Z[0])
    A = [[sum(z[i] * z[j] for z in Z) + (lam * len(Z) if i == j and i > 0 else 0.0) for j in range(k)] for i in range(k)]
    b = [sum(z[i] * t for z, t in zip(Z, y)) for i in range(k)]
    w = solve(A, b)
    coef = [w[j + 1] / std[j] for j in range(len(mean))]
    intercept = w[0] - sum(w[j + 1] * mean[j] / std[j] for j in range(len(mean)))
    return {'mean': mean, 'std': std, 'weights': w, 'coefficients': coef, 'intercept': intercept, 'lambda': lam}


def predict_linear(a, X):
    return [a['weights'][0] + sum(w * z for w, z in zip(a['weights'][1:], standardise(x, a['mean'], a['std']))) for x in X]


def train_logistic(X, labels, params):
    classes = sorted(set(labels))
    if len(classes) != 2:
        raise ModelError('A two-class model needs exactly two target values; found ' + str(len(classes)) + ': ' + ', '.join(classes[:5]))
    y = [1.0 if v == classes[1] else 0.0 for v in labels]
    lam = float(params.get('lambda', 0.01))
    iters = max(1, min(int(params.get('iterations', 50)), 200))
    mean, std = scaler(X)
    Z = [[1.0] + standardise(x, mean, std) for x in X]
    k = len(Z[0])
    n = float(len(Z))

    def loss(w):
        s = 0.0
        for z, t in zip(Z, y):
            m = sum(wi * zi for wi, zi in zip(w, z))
            # log(1 + e^m) - t*m, computed without overflow
            s += (m if m > 0 else 0.0) + math.log1p(math.exp(-abs(m))) - t * m
        return s / n + 0.5 * lam * sum(wj * wj for wj in w[1:])

    # Newton's method (iteratively reweighted least squares) on the regularised log-loss: a few passes over the rows
    # instead of hundreds of gradient steps, so large tables train in seconds in plain Python.
    w = [0.0] * k
    cur = loss(w)
    for _ in range(iters):
        g = [0.0] * k
        H = [[0.0] * k for _ in range(k)]
        for z, t in zip(Z, y):
            p = sigmoid(sum(wi * zi for wi, zi in zip(w, z)))
            e = p - t
            v = p * (1.0 - p)
            for i in range(k):
                zi = z[i]
                g[i] += e * zi
                if v:
                    Hi = H[i]
                    vz = v * zi
                    for j in range(i, k):
                        Hi[j] += vz * z[j]
        for i in range(k):
            g[i] = g[i] / n + (lam * w[i] if i > 0 else 0.0)
            for j in range(i, k):
                H[i][j] = H[i][j] / n + (lam if i == j and i > 0 else 0.0)
                H[j][i] = H[i][j]
        H[0][0] += 1e-9  # the intercept is unregularised; keep the system solvable when every row has one class
        try:
            step = solve(H, g)
        except ModelError:
            break
        # Halve the step while it does not lower the loss (guards against overshooting).
        a = 1.0
        for _h in range(20):
            nw = [wi - a * si for wi, si in zip(w, step)]
            nl = loss(nw)
            if nl <= cur:
                break
            a *= 0.5
        else:
            break
        done = cur - nl < 1e-10 and max(abs(a * s) for s in step) < 1e-7
        w, cur = nw, nl
        if done:
            break
    return {'mean': mean, 'std': std, 'weights': w, 'classes': classes, 'threshold': float(params.get('threshold', 0.5)), 'lambda': lam}


def predict_logistic(a, X):
    out = []
    for x in X:
        p = sigmoid(a['weights'][0] + sum(w * z for w, z in zip(a['weights'][1:], standardise(x, a['mean'], a['std']))))
        # probability: how sure the model is of the label it gives; scores: the probability of each class
        hit = p >= a['threshold']
        out.append({'label': a['classes'][1] if hit else a['classes'][0], 'probability': round(p if hit else 1 - p, 6),
                    'scores': {a['classes'][0]: round(1 - p, 6), a['classes'][1]: round(p, 6)}})
    return out


def train_zscore(X, params):
    mean, std = scaler(X)
    return {'mean': mean, 'std': std, 'threshold': float(params.get('threshold', 3.0))}


def predict_zscore(a, X):
    out = []
    for x in X:
        s = max(abs(z) for z in standardise(x, a['mean'], a['std'])) if x else 0.0
        out.append({'score': round(s, 6), 'anomaly': s > a['threshold']})
    return out


def num_text(v):
    return ('%.6g' % v)


def train_tree(X, y, params, regression):
    """CART on numeric features. Candidate thresholds per feature are the midpoints between distinct values, or at most
    `bins` quantile cut points; each row's bin is computed once, so a tree level costs one pass over the rows per
    feature (histogram splitting). Classification minimises Gini impurity, regression the squared error."""
    max_depth = max(1, min(int(params.get('maxDepth', 5)), 12))
    min_leaf = max(1, int(params.get('minLeaf', 5)))
    nbins = max(2, min(int(params.get('bins', 32)), 256))
    n, k = len(X), len(X[0])
    classes = sorted(set(y)) if not regression else None
    if not regression and len(classes) < 2:
        raise ModelError('A classification tree needs at least two target values; found ' + str(len(classes)))
    cix = {c: i for i, c in enumerate(classes)} if classes else None
    yv = [cix[v] for v in y] if classes else [float(v) for v in y]
    ths = []
    for j in range(k):
        vals = sorted(set(x[j] for x in X))
        if len(vals) <= nbins + 1:
            t = [(a + b) / 2.0 for a, b in zip(vals, vals[1:])]
        else:
            col = sorted(x[j] for x in X)
            t = sorted(set(col[int(len(col) * q / nbins)] for q in range(1, nbins)))
            t = [v for v in t if v < vals[-1]]
        ths.append(t)
    import bisect
    B = [[bisect.bisect_left(ths[j], x[j]) for j in range(k)] for x in X]  # x <= ths[j][b] for every b >= bin
    nodes = []
    importance = [0.0] * k

    def leaf(idx):
        if regression:
            m = sum(yv[i] for i in idx) / len(idx)
            return {'v': m, 'n': len(idx)}
        cnt = [0] * len(classes)
        for i in idx:
            cnt[yv[i]] += 1
        return {'c': cnt, 'n': len(idx)}

    def impurity_stats(idx):
        if regression:
            s = sum(yv[i] for i in idx); q = sum(yv[i] * yv[i] for i in idx)
            return q - s * s / len(idx)
        cnt = [0] * len(classes)
        for i in idx:
            cnt[yv[i]] += 1
        m = float(len(idx))
        return m * (1.0 - sum((c / m) ** 2 for c in cnt))

    def build(idx, depth):
        me = len(nodes)
        nodes.append(None)
        node_imp = impurity_stats(idx)
        best = None
        if depth < max_depth and len(idx) >= 2 * min_leaf and node_imp > 1e-12:
            m = len(idx)
            for j in range(k):
                nb = len(ths[j]) + 1
                if nb < 2:
                    continue
                if regression:
                    cn = [0] * nb; cs = [0.0] * nb; cq = [0.0] * nb
                    for i in idx:
                        b = B[i][j]; t = yv[i]
                        cn[b] += 1; cs[b] += t; cq[b] += t * t
                    tn, ts, tq = m, sum(cs), sum(cq)
                    ln = 0; ls = 0.0; lq = 0.0
                    for b in range(nb - 1):
                        ln += cn[b]; ls += cs[b]; lq += cq[b]
                        rn = tn - ln
                        if ln < min_leaf or rn < min_leaf:
                            continue
                        rs = ts - ls; rq = tq - lq
                        imp = (lq - ls * ls / ln) + (rq - rs * rs / rn)
                        if best is None or imp < best[0] - 1e-12:
                            best = (imp, j, b)
                else:
                    kc = len(classes)
                    cnt = [[0] * kc for _ in range(nb)]
                    for i in idx:
                        cnt[B[i][j]][yv[i]] += 1
                    tot = [sum(cnt[b][c] for b in range(nb)) for c in range(kc)]
                    left = [0] * kc; ln = 0
                    for b in range(nb - 1):
                        row = cnt[b]
                        for c in range(kc):
                            left[c] += row[c]
                        ln += sum(row)
                        rn = m - ln
                        if ln < min_leaf or rn < min_leaf:
                            continue
                        gl = ln - sum(v * v for v in left) / float(ln)
                        gr = rn - sum((t - v) * (t - v) for t, v in zip(tot, left)) / float(rn)
                        imp = gl + gr
                        if best is None or imp < best[0] - 1e-12:
                            best = (imp, j, b)
        if best is None or node_imp - best[0] <= 1e-12:
            nodes[me] = leaf(idx)
            return me
        _, j, b = best
        importance[j] += node_imp - best[0]
        li = [i for i in idx if B[i][j] <= b]
        ri = [i for i in idx if B[i][j] > b]
        nodes[me] = {'f': j, 't': ths[j][b], 'n': len(idx)}
        nodes[me]['l'] = build(li, depth + 1)
        nodes[me]['r'] = build(ri, depth + 1)
        return me

    build(list(range(n)), 0)
    total = sum(importance)
    return {'nodes': nodes, 'classes': classes, 'regression': regression, 'maxDepth': max_depth, 'minLeaf': min_leaf,
            'importance': [round(v / total, 6) if total > 0 else 0.0 for v in importance],
            'leaves': sum(1 for nd in nodes if 'f' not in nd)}


def tree_rule(a, x, features):
    """The leaf of x and its rule, with the conditions on each feature merged into one range."""
    nodes = a['nodes']
    i = 0
    lo, hi = {}, {}
    while 'f' in nodes[i]:
        nd = nodes[i]
        j, t = nd['f'], nd['t']
        if x[j] <= t:
            hi[j] = min(hi.get(j, t), t); i = nd['l']
        else:
            lo[j] = max(lo.get(j, t), t); i = nd['r']
    parts = []
    for j in sorted(set(lo) | set(hi)):
        name = features[j] if features and j < len(features) else 'x' + str(j)
        if j in lo and j in hi:
            parts.append(num_text(lo[j]) + ' < ' + name + ' <= ' + num_text(hi[j]))
        elif j in lo:
            parts.append(name + ' > ' + num_text(lo[j]))
        else:
            parts.append(name + ' <= ' + num_text(hi[j]))
    return nodes[i], ' and '.join(parts) or 'all rows'


def predict_tree(a, X, features):
    out = []
    for x in X:
        nd, rule = tree_rule(a, x, features)
        if a['regression']:
            out.append({'value': round(nd['v'], 6), 'rule': rule, 'support': nd['n']})
        else:
            cnt = nd['c']; m = float(sum(cnt)) or 1.0
            best = max(range(len(cnt)), key=lambda c: (cnt[c], -c))
            out.append({'label': a['classes'][best], 'probability': round(cnt[best] / m, 6),
                        'scores': {a['classes'][c]: round(cnt[c] / m, 6) for c in range(len(cnt))}, 'rule': rule, 'support': nd['n']})
    return out


# ---------------------------------------------------------------- plugins
_plugins = {}


def plugin_info(name):
    if not PLUGIN_DIR:
        raise ModelError('No plugin folder is configured')
    if not name or any(c in name for c in '/\\:') or name.startswith('.'):
        raise ModelError('Invalid plugin name')
    folder = os.path.join(PLUGIN_DIR, name)
    with open(os.path.join(folder, 'plugin.json'), encoding='utf-8') as f:
        info = json.load(f)
    info['folder'] = folder
    if info.get('task') not in ('regression', 'classification', 'anomaly'):
        raise ModelError('Plugin ' + name + ': task must be regression, classification or anomaly')
    return info


def plugin_module(name):
    info = plugin_info(name)
    key = name + '@' + str(info.get('version'))
    if key in _plugins:
        return info, _plugins[key]
    inside = os.path.normpath(info['folder']) + os.sep
    for lib in info.get('libs') or []:
        p = os.path.normpath(os.path.join(info['folder'], lib))
        if (p + os.sep).startswith(inside) and p not in sys.path:
            sys.path.insert(0, p)
    entry = os.path.normpath(os.path.join(info['folder'], info.get('entry') or 'model.py'))
    if not entry.startswith(inside):
        raise ModelError('Plugin ' + name + ': entry must be inside the plugin folder')
    spec = importlib.util.spec_from_file_location('eagle_plugin_' + name.replace('-', '_'), entry)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for fn in ('train', 'predict'):
        if not callable(getattr(mod, fn, None)):
            raise ModelError('Plugin ' + name + ' has no ' + fn + '() function')
    _plugins[key] = mod
    return info, mod


def list_plugins():
    out = []
    if PLUGIN_DIR and os.path.isdir(PLUGIN_DIR):
        for name in sorted(os.listdir(PLUGIN_DIR)):
            if os.path.isfile(os.path.join(PLUGIN_DIR, name, 'plugin.json')):
                try:
                    i = plugin_info(name)
                    out.append({'name': name, 'version': i.get('version'), 'task': i.get('task'), 'description': i.get('description', '')})
                except Exception as e:  # a broken plugin is listed with its problem
                    out.append({'name': name, 'error': str(e)})
    return out


# ---------------------------------------------------------------- operations
def task_of(req):
    alg = req.get('algorithm') or ''
    if alg.startswith('plugin:'):
        return plugin_info(alg[7:])['task']
    if alg not in BUILTIN:
        raise ModelError('Unknown algorithm ' + alg)
    return BUILTIN[alg]


def run_predict(alg, artifact, rows, features):
    """Predictions for every row (None where a feature is missing)."""
    X, kept = features_of(rows, features)
    if alg.startswith('plugin:'):
        _, mod = plugin_module(alg[7:])
        got = list(mod.predict(artifact, [rows[i] for i in kept], features)) if kept else []
    elif alg == 'linear':
        got = predict_linear(artifact, X)
    elif alg == 'logistic':
        got = predict_logistic(artifact, X)
    elif alg in ('tree', 'regtree'):
        got = predict_tree(artifact, X, features)
    else:
        got = predict_zscore(artifact, X)
    if len(got) != len(kept):
        raise ModelError('The model returned ' + str(len(got)) + ' predictions for ' + str(len(kept)) + ' rows')
    out = [None] * len(rows)
    for i, p in zip(kept, got):
        out[i] = p
    return out


def is_anomaly_label(t):
    if isinstance(t, bool):
        return t
    v = num(t)
    if v is not None:
        return v != 0
    return str(t).strip().lower() in ('true', 'yes', 'y', 'anomaly', 'abnormal', 'fault', 'bad')


def metrics(task, preds, truth, labelled=False):
    pairs = [(p, t) for p, t in zip(preds, truth) if p is not None and t is not None]
    n = len(pairs)
    if not n:
        return {'rows': 0}
    if task == 'regression':
        vals = [(float(p if not isinstance(p, dict) else p.get('value')), float(t)) for p, t in pairs]
        err = [p - t for p, t in vals]
        mean_t = sum(t for _, t in vals) / n
        ss_tot = sum((t - mean_t) ** 2 for _, t in vals)
        ss_res = sum(e * e for e in err)
        return {'rows': n, 'mae': round(sum(abs(e) for e in err) / n, 6), 'rmse': round(math.sqrt(ss_res / n), 6),
                'r2': round(1 - ss_res / ss_tot, 6) if ss_tot > 0 else None}
    if task == 'classification':
        labels = [str(p.get('label') if isinstance(p, dict) else p) for p, _ in pairs]
        truth_s = [str(t) for _, t in pairs]
        classes = sorted(set(truth_s) | set(labels))
        pos = classes[-1]
        tp = sum(1 for p, t in zip(labels, truth_s) if p == pos and t == pos)
        fp = sum(1 for p, t in zip(labels, truth_s) if p == pos and t != pos)
        fn = sum(1 for p, t in zip(labels, truth_s) if p != pos and t == pos)
        acc = sum(1 for p, t in zip(labels, truth_s) if p == t) / n
        prec = tp / (tp + fp) if tp + fp else 0.0
        rec = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
        return {'rows': n, 'positive': pos, 'accuracy': round(acc, 6), 'precision': round(prec, 6), 'recall': round(rec, 6), 'f1': round(f1, 6)}
    flag = [bool(p.get('anomaly') if isinstance(p, dict) else p) for p, _ in pairs]
    flagged = sum(flag)
    out = {'rows': n, 'anomalies': flagged, 'anomalyRate': round(flagged / n, 6)}
    if labelled:
        real = [is_anomaly_label(t) for _, t in pairs]
        tp = sum(1 for f, r in zip(flag, real) if f and r)
        fp = sum(1 for f, r in zip(flag, real) if f and not r)
        fn = sum(1 for f, r in zip(flag, real) if not f and r)
        prec = tp / (tp + fp) if tp + fp else 0.0
        rec = tp / (tp + fn) if tp + fn else 0.0
        out.update({'labelled': sum(real), 'precision': round(prec, 6), 'recall': round(rec, 6),
                    'f1': round(2 * prec * rec / (prec + rec), 6) if prec + rec else 0.0})
    return out


def op_train(req):
    alg = req.get('algorithm') or ''
    features = req.get('features') or []
    target = req.get('target')
    params = req.get('params') or {}
    rows = req.get('rows') or []
    task = task_of(req)
    if task != 'anomaly' and not target:
        raise ModelError('Choose the column to predict (target)')
    usable = [r for r in rows if all(num(r.get(f)) is not None for f in features) and (task == 'anomaly' or (r.get(target) is not None and r.get(target) != ''))]
    if task == 'regression':
        usable = [r for r in usable if num(r.get(target)) is not None]
    skipped = len(rows) - len(usable)
    if len(usable) < max(3, len(features) + 2):
        raise ModelError('Not enough complete rows to train: ' + str(len(usable)) + ' (rows with an empty or non-numeric feature are skipped)')
    order = list(range(len(usable)))
    random.Random(int(req.get('seed', 42))).shuffle(order)
    share = float(req.get('testShare', 0.2))
    n_test = int(round(len(usable) * share)) if len(usable) >= 10 and share > 0 else 0
    test = [usable[i] for i in order[:n_test]]
    train = [usable[i] for i in order[n_test:]]
    if alg.startswith('plugin:'):
        info, mod = plugin_module(alg[7:])
        artifact = mod.train(train, features, target, params)
        json.dumps(artifact)  # must be storable
    else:
        X, _ = features_of(train, features)
        if alg == 'linear':
            artifact = train_linear(X, [float(r[target]) for r in train], params)
        elif alg == 'logistic':
            artifact = train_logistic(X, [str(r[target]) for r in train], params)
        elif alg == 'tree':
            artifact = train_tree(X, [str(r[target]) for r in train], params, False)
        elif alg == 'regtree':
            artifact = train_tree(X, [float(r[target]) for r in train], params, True)
        else:
            artifact = train_zscore(X, params)
    evaluated = test if test else train
    preds = run_predict(alg, artifact, evaluated, features)
    m = metrics(task, preds, [r.get(target) if target else 0 for r in evaluated], labelled=bool(target) and task == 'anomaly')
    if isinstance(artifact, dict) and isinstance(artifact.get('importance'), list):
        m['importance'] = {f: v for f, v in zip(features, artifact['importance'])}
        m['leaves'] = artifact.get('leaves')
    m['on'] = 'held-out rows' if test else 'training rows (too few rows to hold some out)'
    return {'artifact': artifact, 'metrics': m, 'task': task, 'trainRows': len(train), 'testRows': len(test), 'skipped': skipped}


def op_evaluate(req):
    task = task_of(req)
    rows = req.get('rows') or []
    target = req.get('target')
    preds = run_predict(req['algorithm'], req['artifact'], rows, req.get('features') or [])
    m = metrics(task, preds, [r.get(target) if target else 0 for r in rows], labelled=bool(target) and task == 'anomaly')
    m['on'] = 'current data'
    return {'metrics': m, 'skipped': sum(1 for p in preds if p is None)}


def op_predict(req):
    return {'predictions': run_predict(req['algorithm'], req['artifact'], req.get('rows') or [], req.get('features') or [])}


def op_hello(_req):
    return {'python': sys.version.split()[0], 'executable': sys.executable, 'algorithms': sorted(BUILTIN.keys()), 'plugins': list_plugins()}


OPS = {'hello': op_hello, 'train': op_train, 'predict': op_predict, 'evaluate': op_evaluate}


def main():
    for line in IN:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get('id')
            fn = OPS.get(req.get('op'))
            if not fn:
                raise ModelError('Unknown operation ' + str(req.get('op')))
            text = json.dumps({'id': rid, 'ok': True, 'result': fn(req)}, allow_nan=False, default=str)
        except ModelError as e:
            text = json.dumps({'id': rid, 'ok': False, 'error': str(e)})
        except Exception as e:  # report, keep serving
            traceback.print_exc()
            text = json.dumps({'id': rid, 'ok': False, 'error': type(e).__name__ + ': ' + str(e)})
        PROTOCOL_OUT.write(text + '\n')
        PROTOCOL_OUT.flush()


if __name__ == '__main__':
    main()
