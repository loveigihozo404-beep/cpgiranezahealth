<?php
declare(strict_types=1);
require_once __DIR__ . '/../pg-sql.php';

function check(bool $condition, string $message): void
{
    if (!$condition) { fwrite(STDERR, "FAIL: {$message}\n"); exit(1); }
    echo "PASS: {$message}\n";
}

[$sql, $params] = cpghCompilePgParameters('SELECT $1::integer + $2::integer', [4, 7]);
check($sql === 'SELECT ?::integer + ?::integer' && $params === [4, 7], 'numbered PostgreSQL parameters become PDO positional binds');
[$sql, $params] = cpghCompilePgParameters("SELECT $2, '$1', \"$3\" -- $4\n/* $5 */ $1", ['first', 'second']);
check($sql === "SELECT ?, '$1', \"$3\" -- $4\n/* $5 */ ?" && $params === ['second', 'first'], 'reordered binds translate while quoted text and comments remain unchanged');
[$sql, $params] = cpghCompilePgParameters('SELECT $1, $1, $tag$ literal $2 $tag$', ['repeat']);
check($sql === 'SELECT ?, ?, $tag$ literal $2 $tag$' && $params === ['repeat', 'repeat'], 'repeated binds and dollar-quoted bodies are preserved');
try {
    cpghCompilePgParameters('SELECT $2', ['unused', 'used']);
    check(false, 'unused SQL parameters are rejected');
} catch (InvalidArgumentException) {
    check(true, 'unused SQL parameters are rejected');
}
try {
    cpghCompilePgParameters('SELECT $2', ['only-one']);
    check(false, 'missing SQL parameters are rejected');
} catch (InvalidArgumentException) {
    check(true, 'missing SQL parameters are rejected');
}
echo "All PostgreSQL bridge compiler checks passed.\n";
