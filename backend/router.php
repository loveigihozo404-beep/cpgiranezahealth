<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/api.php';

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'GET' && preg_match('#^/uploads/images/([a-f0-9]{32}\.(?:jpg|png|webp|gif))$#', $path, $match)) {
    $file = __DIR__ . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'images' . DIRECTORY_SEPARATOR . $match[1];
    if (!is_file($file)) {
        http_response_code(404);
        return true;
    }

    $extension = strtolower(pathinfo($match[1], PATHINFO_EXTENSION));
    $contentTypes = ['jpg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif'];
    header('Content-Type: ' . $contentTypes[$extension]);
    header('Content-Length: ' . (string) filesize($file));
    header('Cache-Control: public, max-age=31536000, immutable');
    header('X-Content-Type-Options: nosniff');
    readfile($file);
    return true;
}

if (in_array($method, ['GET', 'HEAD'], true) && preg_match('#^/uploads/videos/([a-f0-9]{32}\.(?:mp4|webm|ogv))$#', $path, $match)) {
    $file = __DIR__ . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'videos' . DIRECTORY_SEPARATOR . $match[1];
    if (!is_file($file)) {
        http_response_code(404);
        return true;
    }

    $extension = strtolower(pathinfo($match[1], PATHINFO_EXTENSION));
    $contentTypes = ['mp4' => 'video/mp4', 'webm' => 'video/webm', 'ogv' => 'video/ogg'];
    $size = filesize($file);
    $start = 0;
    $end = $size - 1;
    $status = 200;
    $range = $_SERVER['HTTP_RANGE'] ?? '';
    if ($range !== '') {
        if (!preg_match('/^bytes=(\d*)-(\d*)$/', $range, $rangeMatch) || ($rangeMatch[1] === '' && $rangeMatch[2] === '')) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            return true;
        }
        if ($rangeMatch[1] === '') {
            $suffixLength = (int) $rangeMatch[2];
            $start = max(0, $size - $suffixLength);
        } else {
            $start = (int) $rangeMatch[1];
            if ($rangeMatch[2] !== '') {
                $end = min((int) $rangeMatch[2], $end);
            }
        }
        if ($start > $end || $start >= $size) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            return true;
        }
        $status = 206;
    }

    http_response_code($status);
    header('Content-Type: ' . $contentTypes[$extension]);
    header('Content-Length: ' . (string) ($end - $start + 1));
    header('Accept-Ranges: bytes');
    header('X-Content-Type-Options: nosniff');
    header('Content-Disposition: inline; filename="' . $match[1] . '"');
    header('Cache-Control: public, max-age=31536000, immutable');
    if ($status === 206) {
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    }
    if ($method === 'GET') {
        $handle = fopen($file, 'rb');
        if ($handle !== false) {
            fseek($handle, $start);
            $remaining = $end - $start + 1;
            while ($remaining > 0 && !feof($handle)) {
                $chunk = fread($handle, min(8192, $remaining));
                if ($chunk === false || $chunk === '') {
                    break;
                }
                echo $chunk;
                $remaining -= strlen($chunk);
            }
            fclose($handle);
        }
    }
    return true;
}

if ($path === '/' || $path === '/api' || $path === '/api/health') {
    apiHandleRequest();
    return true;
}

if (str_starts_with($path, '/api/')) {
    apiHandleRequest();
    return true;
}

return false;
