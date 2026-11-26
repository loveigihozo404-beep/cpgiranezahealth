<?php
declare(strict_types=1);

/** Translate node-postgres $n placeholders to PDO positional placeholders. */
function cpghCompilePgParameters(string $sql, array $params): array
{
    if (strlen($sql) > 100_000 || count($params) > 500) {
        throw new InvalidArgumentException('Query exceeds bridge limits.');
    }
    $out = '';
    $ordered = [];
    $length = strlen($sql);
    $state = 'normal';
    $escapeString = false;
    $used = [];
    $dollarTag = '';
    for ($i = 0; $i < $length; $i++) {
        $char = $sql[$i];
        $next = $i + 1 < $length ? $sql[$i + 1] : '';
        if ($state === 'single' || $state === 'escape-single' || $state === 'double' || $state === 'backtick') {
            $out .= $char;
            $close = in_array($state, ['single', 'escape-single'], true) ? "'" : ($state === 'double' ? '"' : '`');
            if ($state === 'escape-single' && $char === '\\' && $i + 1 < $length) {
                $out .= $sql[++$i];
            } elseif ($char === $close) {
                if ($next === $close) $out .= $sql[++$i];
                else $state = 'normal';
            }
            continue;
        }
        if ($state === 'line-comment') {
            $out .= $char;
            if ($char === "\n") $state = 'normal';
            continue;
        }
        if ($state === 'block-comment') {
            $out .= $char;
            if ($char === '*' && $next === '/') { $out .= $sql[++$i]; $state = 'normal'; }
            continue;
        }
        if ($state === 'dollar-quote') {
            if (substr($sql, $i, strlen($dollarTag)) === $dollarTag) {
                $out .= $dollarTag;
                $i += strlen($dollarTag) - 1;
                $state = 'normal';
            } else $out .= $char;
            continue;
        }
        if ($char === "'") {
            $prefix = $i > 0 ? $sql[$i - 1] : '';
            $beforePrefix = $i > 1 ? $sql[$i - 2] : '';
            $escapeString = strtolower($prefix) === 'e' && ($beforePrefix === '' || !preg_match('/[A-Za-z0-9_$]/', $beforePrefix));
            $state = $escapeString ? 'escape-single' : 'single'; $out .= $char; continue;
        }
        if ($char === '"') { $state = 'double'; $out .= $char; continue; }
        if ($char === '`') { $state = 'backtick'; $out .= $char; continue; }
        if ($char === '-' && $next === '-') { $state = 'line-comment'; $out .= '--'; $i++; continue; }
        if ($char === '/' && $next === '*') { $state = 'block-comment'; $out .= '/*'; $i++; continue; }
        if ($char === '$' && preg_match('/\G(?:\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/', $sql, $match, 0, $i)) {
            $dollarTag = $match[0]; $state = 'dollar-quote'; $out .= $dollarTag; $i += strlen($dollarTag) - 1; continue;
        }
        if ($char === '$' && preg_match('/\G\$([1-9][0-9]*)/A', substr($sql, $i), $match)) {
            $index = (int)$match[1] - 1;
            if (!array_key_exists($index, $params)) throw new InvalidArgumentException('Missing SQL parameter.');
            $out .= '?'; $ordered[] = $params[$index]; $used[$index] = true; $i += strlen($match[0]) - 1; continue;
        }
        $out .= $char;
    }
    if ($state === 'single' || $state === 'escape-single' || $state === 'double' || $state === 'backtick' || $state === 'block-comment' || $state === 'dollar-quote') {
        throw new InvalidArgumentException('Unterminated SQL token.');
    }
    if (count($used) !== count($params) || ($used !== [] && max(array_keys($used)) !== count($params) - 1)) {
        throw new InvalidArgumentException('Unused SQL parameter.');
    }
    return [$out, $ordered];
}
