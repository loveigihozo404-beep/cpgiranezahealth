<?php
declare(strict_types=1);

// API responses are JSON; PHP diagnostics belong in the server log, never in the body.
ini_set('display_errors', '0');
ini_set('display_startup_errors', '0');
ini_set('html_errors', '0');
ini_set('log_errors', '1');

require_once __DIR__ . '/security.php';
require_once __DIR__ . '/files.php';
require_once __DIR__ . '/validation.php';

function apiReply(array $body, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function apiFail(string $message, int $status = 400, string $code = 'BAD_REQUEST'): never
{
    apiReply(['error' => $message, 'code' => $code], $status);
}

function apiJsonBody(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || $raw === '') {
        return [];
    }
    $body = json_decode($raw, true);
    if (!is_array($body)) {
        apiFail('Request body must be a JSON object.', 400, 'INVALID_JSON');
    }
    return $body;
}

function apiUser(PDO $pdo, int $id): ?array
{
    $query = $pdo->prepare("SELECT h.id, h.first_name, h.last_name, h.email, h.phone, h.role, h.name,
        h.status, h.email_verified, h.is_archived, h.created_at, h.updated_at,
        sp.languages, sp.identification_number, sp.country, sp.age, sp.gender, sp.programme, sp.location, sp.district, sp.province, sp.student_number, sp.profile_image
        FROM health h LEFT JOIN student_profiles sp ON sp.user_id = h.id WHERE h.id = ?");
    $query->execute([$id]);
    $row = $query->fetch();
    if (!$row) {
        return null;
    }

    $profile = [
        'id' => (string) $row['id'],
        'full_name' => $row['name'] ?: trim($row['first_name'] . ' ' . $row['last_name']),
        'email' => $row['email'],
        'phone' => $row['phone'],
        'role' => strtoupper($row['role']),
        'request_status' => strtoupper($row['status']),
        'email_verified' => (bool) $row['email_verified'],
        'created_at' => $row['created_at'],
        'updated_at' => $row['updated_at'],
        'age' => $row['age'],
        'sex' => $row['gender'],
        'diploma' => $row['programme'],
        'residence' => $row['location'],
        'address' => $row['district'],
        'country' => $row['country'] ?: ($row['province'] ? 'Rwanda' : null),
        'student_number' => $row['student_number'],
        'avatar_url' => $row['profile_image'],
        'avatar_path' => $row['profile_image'],
        'languages' => $row['languages'],
        'identification_number' => $row['identification_number'],
        'is_archived' => (bool) $row['is_archived'],
        'first_name' => $row['first_name'],
        'last_name' => $row['last_name'],
    ];

    return $profile;
}

function apiCreateSession(PDO $pdo, array $user): array
{
    apiCheckAccount($user);
    $token = bin2hex(random_bytes(32));
    $expiresAt = (new DateTimeImmutable('now'))->modify('+' . appConfig()['session_days'] . ' days');
    $insert = $pdo->prepare('INSERT INTO api_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)');
    $insert->execute([(int) $user['id'], hash('sha256', $token), $expiresAt->format('Y-m-d H:i:s')]);
    $safeUser = ['id' => $user['id'], 'email' => $user['email'], 'role' => $user['role']];

    return [
        'token' => $token,
        'session' => ['access_token' => $token, 'expires_at' => $expiresAt->getTimestamp(), 'user' => $safeUser],
        'user' => $safeUser,
    ];
}

function apiCurrentUser(PDO $pdo): ?array
{
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!preg_match('/^Bearer ([a-f0-9]{64})$/i', $header, $matches)) {
        return null;
    }
    $query = $pdo->prepare("SELECT user_id FROM api_sessions WHERE token_hash = ? AND expires_at > NOW()");
    $query->execute([hash('sha256', strtolower($matches[1]))]);
    $session = $query->fetch();
    $user = $session ? apiUser($pdo, (int) $session['user_id']) : null;
    return $user && apiAccountAllowed($user) ? $user : null;
}

function apiRequireAdmin(?array $user): void
{
    if (!$user) {
        apiFail('Sign in to continue.', 401, 'UNAUTHENTICATED');
    }
    if ($user['role'] !== 'ADMIN') {
        apiFail('Administrator access is required.', 403, 'FORBIDDEN');
    }
}

function apiUploadImage(?array $user): never
{
    apiRequireAdmin($user);
    $upload = $_FILES['image'] ?? null;
    if (!is_array($upload) || !isset($upload['error'], $upload['tmp_name'], $upload['size'])) {
        apiFail('Choose an image to upload.', 422, 'FILE_REQUIRED');
    }
    if ((int) $upload['error'] !== UPLOAD_ERR_OK) {
        $message = match ((int) $upload['error']) {
            UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE => 'The image is too large. Maximum size is 8 MB.',
            UPLOAD_ERR_NO_FILE => 'Choose an image to upload.',
            default => 'The image could not be uploaded. Please try again.',
        };
        apiFail($message, 422, 'UPLOAD_FAILED');
    }
    if ((int) $upload['size'] < 1 || (int) $upload['size'] > 8 * 1024 * 1024) {
        apiFail('The image must be between 1 byte and 8 MB.', 422, 'INVALID_FILE_SIZE');
    }
    if (!is_uploaded_file($upload['tmp_name'])) {
        apiFail('The uploaded image is invalid.', 422, 'INVALID_UPLOAD');
    }

    $imageInfo = @getimagesize($upload['tmp_name']);
    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($upload['tmp_name']);
    $extensions = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'image/gif' => 'gif'];
    if (!is_array($imageInfo) || !isset($extensions[$mime]) || $imageInfo['mime'] !== $mime) {
        apiFail('Upload a valid JPEG, PNG, WebP, or GIF image.', 422, 'INVALID_IMAGE');
    }
    if ($imageInfo[0] > 12000 || $imageInfo[1] > 12000) {
        apiFail('Image dimensions cannot exceed 12,000 by 12,000 pixels.', 422, 'IMAGE_DIMENSIONS_EXCEEDED');
    }

    $directory = __DIR__ . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'images';
    if (!is_dir($directory) && !mkdir($directory, 0755, true) && !is_dir($directory)) {
        apiFail('Image storage is unavailable. Check the backend uploads folder permissions.', 500, 'STORAGE_UNAVAILABLE');
    }
    $filename = bin2hex(random_bytes(16)) . '.' . $extensions[$mime];
    if (!move_uploaded_file($upload['tmp_name'], $directory . DIRECTORY_SEPARATOR . $filename)) {
        apiFail('The image could not be saved. Check the backend uploads folder permissions.', 500, 'STORAGE_FAILED');
    }

    apiReply([
        'url' => '/uploads/images/' . $filename,
        'name' => basename((string) ($upload['name'] ?? 'image')),
        'type' => $mime,
        'size' => (int) $upload['size'],
    ], 201);
}

function apiUploadVideo(?array $user): never
{
    apiRequireAdmin($user);
    $upload = $_FILES['video'] ?? null;
    if (!is_array($upload) || !isset($upload['error'], $upload['tmp_name'], $upload['size'])) {
        apiFail('Choose a video to upload.', 422, 'FILE_REQUIRED');
    }
    if ((int) $upload['error'] !== UPLOAD_ERR_OK) {
        $message = match ((int) $upload['error']) {
            UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE => 'The video is too large. Maximum size is 100 MB. Check the PHP upload limits.',
            UPLOAD_ERR_NO_FILE => 'Choose a video to upload.',
            default => 'The video could not be uploaded. Please try again.',
        };
        apiFail($message, 422, 'UPLOAD_FAILED');
    }
    if ((int) $upload['size'] < 1 || (int) $upload['size'] > 100 * 1024 * 1024) {
        apiFail('The video must be between 1 byte and 100 MB.', 422, 'INVALID_FILE_SIZE');
    }
    if (!is_uploaded_file($upload['tmp_name'])) {
        apiFail('The uploaded video is invalid.', 422, 'INVALID_UPLOAD');
    }

    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($upload['tmp_name']);
    $extensions = ['video/mp4' => 'mp4', 'video/webm' => 'webm', 'video/ogg' => 'ogv'];
    if (!is_string($mime) || !isset($extensions[$mime])) {
        apiFail('Upload a valid MP4, WebM, or Ogg video.', 422, 'INVALID_VIDEO');
    }

    $directory = __DIR__ . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'videos';
    if (!is_dir($directory) && !mkdir($directory, 0755, true) && !is_dir($directory)) {
        apiFail('Video storage is unavailable. Check the backend uploads folder permissions.', 500, 'STORAGE_UNAVAILABLE');
    }
    $filename = bin2hex(random_bytes(16)) . '.' . $extensions[$mime];
    if (!move_uploaded_file($upload['tmp_name'], $directory . DIRECTORY_SEPARATOR . $filename)) {
        apiFail('The video could not be saved. Check the backend uploads folder permissions.', 500, 'STORAGE_FAILED');
    }

    apiReply([
        'url' => '/uploads/videos/' . $filename,
        'name' => basename((string) ($upload['name'] ?? 'video')),
        'type' => $mime,
        'size' => (int) $upload['size'],
    ], 201);
}

function apiLogFailureDetails(string $event, Throwable $error, ?string $stage = null, ?string $method = null, ?string $route = null): void
{
    $code = (string) $error->getCode();
    $entry = [
        'event' => $event,
        'exception' => get_class($error),
        'code' => preg_match('/^[A-Za-z0-9_-]{1,32}$/', $code) ? $code : 'unavailable',
    ];
    if ($stage !== null && preg_match('/^[a-z_]{1,40}$/', $stage)) {
        $entry['stage'] = $stage;
    }
    if ($method !== null) {
        $entry['method'] = $method;
    }
    if ($route !== null) {
        $entry['route'] = $route;
    }
    if ($error instanceof PDOException) {
        $driverCode = $error->errorInfo[1] ?? null;
        if (is_numeric($driverCode)) {
            $entry['driver_code'] = (int) $driverCode;
        }
        if ((int) $driverCode === 1146 && preg_match("/Table '[A-Za-z0-9_]+\\.([A-Za-z0-9_]+)' doesn't exist/i", $error->getMessage(), $matches)) {
            $entry['missing_table'] = $matches[1];
        }
    }
    $encoded = json_encode($entry, JSON_UNESCAPED_SLASHES);
    if (is_string($encoded)) {
        error_log($encoded);
    }
}

function apiHandleRequest(): void
{
    $startedAt = hrtime(true);
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $requestPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
    $requestPath = preg_replace('#^/api(?=/|$)#', '', $requestPath) ?: '/';
    $logPath = match (true) {
        preg_match('#^/db/[a-z_]+$#', $requestPath) === 1 => '/db/:table',
        preg_match('#^/rpc/[a-z_]+$#', $requestPath) === 1 => '/rpc/:function',
        in_array($requestPath, [
            '/', '/health', '/files', '/uploads/images', '/uploads/videos',
            '/course-material',
            '/auth/me', '/auth/login', '/auth/google', '/auth/register',
            '/auth/logout', '/auth/update-password', '/auth/verify-email',
            '/auth/resend-verification', '/auth/request-password-reset',
            '/auth/reset-password',
        ], true) => $requestPath,
        default => '/unmatched',
    };
    register_shutdown_function(static function () use ($startedAt, $method, $logPath): void {
        $entry = json_encode([
            'event' => 'api_request_complete',
            'method' => $method,
            'route' => $logPath,
            'status' => http_response_code(),
            'duration_ms' => round((hrtime(true) - $startedAt) / 1_000_000, 2),
        ], JSON_UNESCAPED_SLASHES);
        if (is_string($entry)) {
            error_log($entry);
        }
    });

    $config = appConfig();
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin !== '' && !in_array($origin,$config['allowed_origins'],true)) apiFail('Origin is not allowed.',403,'FORBIDDEN_ORIGIN');
    header('X-Content-Type-Options: nosniff');
    if ($origin !== '' && in_array($origin, $config['allowed_origins'], true)) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Vary: Origin');
        header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Upload-Token, Idempotency-Key');
    }
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
        http_response_code(204);
        exit;
    }

    try {
        $path = $requestPath;
        if (($path === '/' || $path === '/health') && $method === 'GET') {
            apiReply(['ok' => true, 'service' => 'CarePath API']);
        }

        $pdo = appDatabase();
        if ($path === '/uploads/images' && $method === 'POST') {
            apiUploadImage(apiCurrentUser($pdo));
        }
        if ($path === '/uploads/videos' && $method === 'POST') {
            apiUploadVideo(apiCurrentUser($pdo));
        }
        if ($path === '/files') {
            $fileBody = isset($_FILES['file']) ? $_POST : ($method === 'POST' ? apiJsonBody() : []);
            apiFileRequest($pdo,$method,$fileBody,apiCurrentUser($pdo));
        }
        if ($path === '/course-material') {
            if ($method !== 'GET') apiFail('Use GET.', 405, 'METHOD_NOT_ALLOWED');
            apiCourseMaterialRequest($pdo, apiCurrentUser($pdo));
        }
        $body = $method === 'POST' ? apiJsonBody() : [];
        if (in_array($path,['/auth/verify-email','/auth/resend-verification','/auth/request-password-reset','/auth/reset-password'],true) && $method === 'POST') apiEmailAction($pdo,$path,$body);
        if ($path === '/auth/me' && $method === 'GET') {
            $user=apiCurrentUser($pdo); if (!$user) apiRequireAdmin(null);
            apiReply(['user'=>['id'=>$user['id'],'email'=>$user['email'],'role'=>$user['role']]]);
        }
        if ((str_starts_with($path,'/db/') || str_starts_with($path,'/rpc/')) && $method !== 'POST') apiFail('Use POST.',405,'METHOD_NOT_ALLOWED');

        if ($path === '/auth/login' && $method === 'POST') {
            apiLogin($pdo, $body);
        }
        if ($path === '/auth/google' && $method === 'POST') {
            apiGoogleLogin($pdo, $body);
        }
        if ($path === '/auth/register' && $method === 'POST') {
            apiRegister($pdo, $body);
        }
        if ($path === '/auth/logout' && $method === 'POST') {
            $pdo->prepare('DELETE FROM api_sessions WHERE token_hash = ?')
                ->execute([hash('sha256', preg_replace('/^Bearer /i', '', $_SERVER['HTTP_AUTHORIZATION'] ?? ''))]);
            apiReply(['ok' => true]);
        }
        if ($path === '/auth/update-password' && $method === 'POST') {
            $user = apiCurrentUser($pdo);
            if (!$user) {
                apiRequireAdmin(null);
            }
            $password = (string) ($body['password'] ?? '');
            if (strlen($password) < 8) {
                apiFail('Password must be at least 8 characters.', 422, 'VALIDATION_ERROR');
            }
            $statement = $pdo->prepare('UPDATE health SET password_hash = ? WHERE id = ?');
            $statement->execute([password_hash($password, PASSWORD_DEFAULT), (int) $user['id']]);
            $pdo->prepare('DELETE FROM api_sessions WHERE user_id=?')->execute([$user['id']]);
            apiReply(['ok' => true]);
        }
        if (str_starts_with($path, '/db/')) {
            apiDatabaseRequest($pdo, substr($path, 4), $body, apiCurrentUser($pdo));
        }
        if (str_starts_with($path, '/rpc/')) {
            apiRpcRequest($pdo, substr($path, 5), $body, apiCurrentUser($pdo));
        }
        if (str_starts_with($path, '/auth/')) {
            apiFail('This authentication action is not available in the local API.', 501, 'NOT_IMPLEMENTED');
        }

        apiFail('API endpoint not found.', 404, 'NOT_FOUND');
    } catch (Throwable $error) {
        if (isset($pdo) && $pdo->inTransaction()) $pdo->rollBack();
        if ($error instanceof PDOException && (int) ($error->errorInfo[1] ?? 0) === 1062) {
            apiFail('A record with these unique values already exists.', 409, 'DUPLICATE_RECORD');
        }
        apiLogFailureDetails('api_request_error', $error, null, $method, $logPath);
        apiFail('The API could not complete this request. Check the local backend log.', 500, 'INTERNAL_ERROR');
    }
}

function apiLogin(PDO $pdo, array $body): never
{
    $email = strtolower(trim((string) ($body['email'] ?? '')));
    $password = (string) ($body['password'] ?? '');
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $password === '') {
        apiFail('Enter a valid email address and password.', 422, 'VALIDATION_ERROR');
    }

    $identity = hash('sha256', $email . '|' . ($_SERVER['REMOTE_ADDR'] ?? 'local'));
    $pdo->prepare("DELETE FROM api_login_attempts WHERE attempted_at < DATE_SUB(NOW(), INTERVAL 1 HOUR)")->execute();
    $count = $pdo->prepare("SELECT COUNT(*) FROM api_login_attempts WHERE identity_hash = ? AND attempted_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)");
    $count->execute([$identity]);
    if ((int) $count->fetchColumn() >= 10) {
        apiFail('Too many sign-in attempts. Wait 15 minutes and try again.', 429, 'RATE_LIMITED');
    }
    $pdo->prepare('INSERT INTO api_login_attempts (identity_hash, attempted_at) VALUES (?, NOW())')->execute([$identity]);

    $lookup = $pdo->prepare('SELECT id, password_hash FROM health WHERE email = ? LIMIT 1');
    $lookup->execute([$email]);
    $account = $lookup->fetch();
    if (!$account || !apiVerifyPassword($password, $account['password_hash'])) {
        apiFail('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }
    if (str_starts_with($account['password_hash'], '$2b$')) {
        $pdo->prepare('UPDATE health SET password_hash = ? WHERE id = ?')
            ->execute([password_hash($password, PASSWORD_DEFAULT), (int) $account['id']]);
    }
    $pdo->prepare('DELETE FROM api_login_attempts WHERE identity_hash = ?')->execute([$identity]);
    $pdo->prepare('UPDATE health SET last_login_at = NOW() WHERE id = ?')->execute([(int) $account['id']]);
    $user = apiUser($pdo, (int) $account['id']);
    if (!$user || !in_array($user['role'], ['ADMIN', 'STUDENT'], true)) {
        apiFail('This account does not have an allowed role.', 403, 'INVALID_ROLE');
    }

    apiReply(apiCreateSession($pdo, $user));
}

function apiGoogleLogin(PDO $pdo, array $body): never
{
    $config = appConfig();
    $clientId = trim((string) $config['google_client_id']);
    if ($clientId === '') {
        apiFail('Google sign-in is not configured. Set CPGH_GOOGLE_CLIENT_ID on the backend.', 503, 'GOOGLE_NOT_CONFIGURED');
    }
    $intent = (string) ($body['intent'] ?? 'signup');
    if (!in_array($intent, ['signup', 'login'], true)) {
        apiFail('Choose a valid Google authentication action.', 422, 'INVALID_AUTH_ACTION');
    }

    $credential = trim((string) ($body['credential'] ?? ''));
    if ($credential === '' || strlen($credential) > 16384) {
        apiFail('A valid Google credential is required.', 422, 'INVALID_GOOGLE_CREDENTIAL');
    }

    $curl = curl_init('https://oauth2.googleapis.com/tokeninfo?id_token=' . rawurlencode($credential));
    if ($curl === false) {
        apiFail('Google sign-in could not be initialized on the server.', 503, 'GOOGLE_UNAVAILABLE');
    }
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
    ]);
    $response = curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    $curlError = curl_error($curl);
    curl_close($curl);
    if (!is_string($response) || $status !== 200) {
        if ($curlError !== '') {
            error_log('[carepath-api] Google credential verification failed: ' . $curlError);
        }
        apiFail('Google sign-in could not verify your account. Please try again.', 503, 'GOOGLE_VERIFICATION_FAILED');
    }

    $identity = json_decode($response, true);
    $verifiedEmail = is_array($identity) && filter_var(
        strtolower((string) ($identity['email_verified'] ?? 'false')),
        FILTER_VALIDATE_BOOLEAN,
    );
    $expiresAt = is_array($identity) ? filter_var($identity['exp'] ?? null, FILTER_VALIDATE_INT) : false;
    $issuer = is_array($identity) ? (string) ($identity['iss'] ?? '') : '';
    $authorizedParty = is_array($identity) ? (string) ($identity['azp'] ?? '') : '';
    if (
        !is_array($identity)
        || !hash_equals($clientId, (string) ($identity['aud'] ?? ''))
        || !in_array($issuer, ['accounts.google.com', 'https://accounts.google.com'], true)
        || ($authorizedParty !== '' && !hash_equals($clientId, $authorizedParty))
        || !$expiresAt
        || $expiresAt <= time()
        || empty($identity['sub'])
        || !$verifiedEmail
        || !filter_var((string) ($identity['email'] ?? ''), FILTER_VALIDATE_EMAIL)
    ) {
        apiFail('Google did not provide a valid, verified account for this application.', 401, 'INVALID_GOOGLE_CREDENTIAL');
    }

    $googleSub = (string) $identity['sub'];
    $email = strtolower((string) $identity['email']);
    $created = false;
    $mapping = $pdo->prepare('SELECT user_id FROM api_google_accounts WHERE google_sub = ? LIMIT 1');
    $mapping->execute([$googleSub]);
    $mappedUserId = $mapping->fetchColumn();

    if ($mappedUserId !== false) {
        $userId = (int) $mappedUserId;
    } else {
        $name = trim((string) ($identity['name'] ?? ''));
        $firstName = trim((string) ($identity['given_name'] ?? ''));
        $lastName = trim((string) ($identity['family_name'] ?? ''));
        if ($firstName === '' || $lastName === '') {
            $parts = preg_split('/\s+/', $name, 2) ?: [];
            $firstName = $firstName !== '' ? $firstName : (string) ($parts[0] ?? '');
            $lastName = $lastName !== '' ? $lastName : (string) ($parts[1] ?? '');
        }
        $firstName = mb_substr($firstName !== '' ? $firstName : 'Google', 0, 100);
        $lastName = mb_substr($lastName !== '' ? $lastName : 'User', 0, 100);
        $fullName = mb_substr($name !== '' ? $name : trim($firstName . ' ' . $lastName), 0, 201);

        try {
            $pdo->beginTransaction();
            $account = $pdo->prepare('SELECT id FROM health WHERE email = ? LIMIT 1');
            $account->execute([$email]);
            $existingUserId = $account->fetchColumn();
            if ($existingUserId !== false) {
                $userId = (int) $existingUserId;
                $pdo->prepare("UPDATE health SET email_verified=1, status=CASE
                    WHEN LOWER(role)='student' AND UPPER(status)='PENDING' THEN 'ACTIVE'
                    ELSE status
                END WHERE id=?")->execute([$userId]);
            } else {
                if ($intent === 'login') {
                    $pdo->rollBack();
                    apiFail('No local account uses this Google identity yet. Create an account first.', 404, 'GOOGLE_ACCOUNT_NOT_FOUND');
                }
                $insert = $pdo->prepare("INSERT INTO health (first_name, last_name, email, phone, password_hash, role, email_verified, name, status)
                    VALUES (?, ?, ?, NULL, ?, 'student', 1, ?, 'active')");
                $insert->execute([
                    $firstName,
                    $lastName,
                    $email,
                    password_hash(bin2hex(random_bytes(32)), PASSWORD_DEFAULT),
                    $fullName,
                ]);
                $userId = (int) $pdo->lastInsertId();
                $pdo->prepare('INSERT INTO student_profiles (user_id) VALUES (?)')->execute([$userId]);
                $created = true;
            }
            $pdo->prepare('INSERT INTO api_google_accounts (google_sub, user_id) VALUES (?, ?)')->execute([$googleSub, $userId]);
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $error;
        }
    }

    $user = apiUser($pdo, $userId);
    if (!$user || !in_array($user['role'], ['ADMIN', 'STUDENT'], true)) {
        apiFail('This account does not have an allowed role.', 403, 'INVALID_ROLE');
    }
    $pdo->prepare('UPDATE health SET last_login_at = NOW() WHERE id = ?')->execute([$userId]);
    apiReply(apiCreateSession($pdo, $user) + ['created' => $created]);
}

function apiRegister(PDO $pdo, array $body): never
{
    $firstName = trim((string) ($body['first_name'] ?? ''));
    $lastName = trim((string) ($body['last_name'] ?? ''));
    $email = strtolower(trim((string) ($body['email'] ?? '')));
    $password = (string) ($body['password'] ?? '');
    $phone = trim((string) ($body['phone'] ?? ''));
    $ageInput = $body['age'] ?? null;
    $age = $ageInput === null || $ageInput === '' ? null : filter_var($ageInput, FILTER_VALIDATE_INT);
    $gender = strtoupper(trim((string) ($body['sex'] ?? '')));
    $programme = trim((string) ($body['diploma'] ?? ''));
    $location = trim((string) ($body['residence'] ?? ''));
    if ($firstName === '' || $lastName === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 8) {
        apiFail('Name, valid email, and a password of at least 8 characters are required.', 422, 'VALIDATION_ERROR');
    }
    if (strlen($firstName) > 100 || strlen($lastName) > 100 || strlen(trim($firstName . ' ' . $lastName)) > 160 || strlen($email)>255 || strlen($password)>1024) {
        apiFail('First and last names must be 100 characters or fewer.', 422, 'VALIDATION_ERROR');
    }
    if ($phone !== '' && !preg_match('/^\+\d{8,15}$/', $phone)) {
        apiFail('Enter a valid international phone number.', 422, 'VALIDATION_ERROR');
    }
    if ($ageInput !== null && $ageInput !== '' && ($age === false || $age < 1 || $age > 120)) {
        apiFail('Enter a valid age between 1 and 120.', 422, 'VALIDATION_ERROR');
    }
    if ($gender !== '' && !in_array($gender, ['FEMALE', 'MALE', 'OTHER'], true)) {
        apiFail('Choose a valid gender option.', 422, 'VALIDATION_ERROR');
    }
    if (strlen($programme) > 180 || strlen($location) > 180) {
        apiFail('Programme and location must be 180 characters or fewer.', 422, 'VALIDATION_ERROR');
    }
    $idempotencyHash = apiEmailRequestIdempotencyHash();
    apiReplayEmailRequest($pdo, $idempotencyHash, $email, 'verify');
    $mailConfigurationError = apiMailConfigurationError();
    if ($mailConfigurationError !== null) {
        apiFail('Registration email service is temporarily unavailable. ' . $mailConfigurationError, 503, 'EMAIL_UNAVAILABLE');
    }
    $outboxConfigurationError = apiEmailOutboxConfigurationError();
    if ($outboxConfigurationError !== null) {
        apiFail('Registration email service is temporarily unavailable. ' . $outboxConfigurationError, 503, 'EMAIL_UNAVAILABLE');
    }
    apiRateLimit($pdo, 'registration', 10);

    $registrationStage = 'begin_transaction';
    try {
        $pdo->beginTransaction();
        $emailHash = hash('sha256', $email);
        $registrationStage = 'lookup_registration_claim';
        $claimLookup = $pdo->prepare('SELECT user_id FROM api_registration_claims WHERE email_hash=? FOR UPDATE');
        $claimLookup->execute([$emailHash]);
        if ($claimLookup->fetch()) {
            $pdo->rollBack();
            apiReplayEmailRequest($pdo, $idempotencyHash, $email, 'verify');
            apiFail('An account already exists for that email address.', 409, 'EMAIL_EXISTS');
        }

        $registrationStage = 'lookup_existing_account';
        $existingAccount = $pdo->prepare('SELECT id FROM health WHERE email=? LIMIT 1');
        $existingAccount->execute([$email]);
        if ($existingAccount->fetchColumn() !== false) {
            $pdo->rollBack();
            apiFail('An account already exists for that email address.', 409, 'EMAIL_EXISTS');
        }

        $registrationStage = 'insert_health_account';
        $insert = $pdo->prepare("INSERT INTO health (first_name, last_name, email, phone, password_hash, role, email_verified, name, status)
            VALUES (?, ?, ?, ?, ?, 'student', 0, ?, 'pending')");
        $insert->execute([$firstName, $lastName, $email, $phone ?: null, password_hash($password, PASSWORD_DEFAULT), trim($firstName . ' ' . $lastName)]);
        $id = (int) $pdo->lastInsertId();
        $registrationStage = 'insert_student_profile';
        $profile = $pdo->prepare('INSERT INTO student_profiles (user_id, age, gender, programme, location, district, province, country, languages, identification_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        $profile->execute([
            $id,
            $age,
            $gender !== '' ? $gender : null,
            $programme !== '' ? $programme : null,
            $location !== '' ? $location : null,
            $body['address'] ?? null,
            ($body['country'] ?? null) === 'Rwanda' ? 'Rwanda' : null,
            $body['country'] ?? null, $body['languages'] ?? null, $body['identification_number'] ?? null,
        ]);
        $registrationStage = 'queue_verification_email';
        apiQueueEmailOutbox($pdo, $id, 'verify', $idempotencyHash);
        $registrationStage = 'insert_registration_claim';
        $pdo->prepare('INSERT INTO api_registration_claims(email_hash,user_id) VALUES (?,?)')
            ->execute([$emailHash, $id]);
        $registrationStage = 'commit_registration';
        $pdo->commit();
    } catch (PDOException $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ($error->getCode() === '23000') {
            apiReplayEmailRequest($pdo, $idempotencyHash, $email, 'verify');
            apiFail('An account already exists for that email address.', 409, 'EMAIL_EXISTS');
        }
        apiLogFailureDetails('registration_transaction_failed', $error, $registrationStage, 'POST', '/auth/register');
        apiFail('Registration could not be queued. Please try again later.', 503, 'REGISTRATION_UNAVAILABLE');
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        apiLogFailureDetails('registration_transaction_failed', $error, $registrationStage, 'POST', '/auth/register');
        apiFail('Registration could not be queued. Please try again later.', 503, 'REGISTRATION_UNAVAILABLE');
    }

    apiReply([
        'user' => ['id' => (string) $id, 'email' => $email, 'role' => 'STUDENT'],
        'session' => null,
        'status' => 'queued',
        'message' => 'Your account is pending email verification. The verification email is queued for delivery.',
    ], 202);
}

function apiActualTable(PDO $pdo, string $table): string
{
    $allowed = [
        'admissions', 'audit_logs', 'careers', 'certificates', 'contact_messages', 'course_categories',
        'course_schedules', 'courses', 'documents', 'enrollments', 'gallery', 'health', 'homecare_requests',
        'homecare_services', 'job_applications', 'news', 'notifications', 'partnership_requests', 'site_settings',
        'student_profiles', 'admission_applications',
    ];
    if ($table === 'profiles') {
        return 'health';
    }
    if (!in_array($table, $allowed, true)) {
        apiFail('This data collection is not available.', 404, 'UNKNOWN_TABLE');
    }
    $check = $pdo->prepare('SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?');
    $check->execute([$table]);
    if (!(int) $check->fetchColumn()) {
        apiFail('The requested collection has not been installed in this database.', 404, 'TABLE_NOT_FOUND');
    }
    return $table;
}

function apiColumns(PDO $pdo, string $table): array
{
    static $cache = [];
    if (!isset($cache[$table])) {
        $query = $pdo->prepare('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?');
        $query->execute([$table]);
        $cache[$table] = array_column($query->fetchAll(), 'COLUMN_NAME');
    }
    return $cache[$table];
}

function apiProfileColumn(string $field): string
{
    return match ($field) {
        'full_name' => 'name',
        'request_status' => 'status',
        default => $field,
    };
}

function apiProfileRow(array $row): array
{
    $row['id'] = (string) $row['id'];
    $row['full_name'] = $row['name'] ?? trim(($row['first_name'] ?? '') . ' ' . ($row['last_name'] ?? ''));
    $row['role'] = strtoupper((string) ($row['role'] ?? 'STUDENT'));
    $row['request_status'] = strtoupper((string) ($row['status'] ?? 'PENDING'));
    $row['is_archived'] = (bool) ($row['is_archived'] ?? false);
    $row['sex'] = $row['gender'] ?? null;
    $row['diploma'] = $row['programme'] ?? null;
    $row['residence'] = $row['location'] ?? null;
    $row['address'] = $row['district'] ?? null;
    $row['country'] = $row['country'] ?? (!empty($row['province']) ? 'Rwanda' : null);
    $row['avatar_url'] = $row['profile_image'] ?? null;
    $row['avatar_path'] = $row['profile_image'] ?? null;
    $row['languages'] = $row['languages'] ?? null;
    $row['identification_number'] = $row['identification_number'] ?? null;
    return $row;
}

function apiDeleteCourse(PDO $pdo, array $body, ?array $user): never
{
    apiRequireAdmin($user);
    $filters = $body['filters'] ?? null;
    if (!is_array($filters) || count($filters) !== 1 || !is_array($filters[0]) || ($filters[0]['field'] ?? null) !== 'id' || ($filters[0]['op'] ?? 'eq') !== 'eq') {
        apiFail('Course deletion requires one exact id filter.', 422, 'FILTER_REQUIRED');
    }
    $courseId = filter_var($filters[0]['value'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if ($courseId === false) apiFail('Choose a valid course.', 422, 'VALIDATION_ERROR');

    $pdo->beginTransaction();
    try {
        $course = $pdo->prepare('SELECT id FROM courses WHERE id=? FOR UPDATE');
        $course->execute([$courseId]);
        if (!$course->fetchColumn()) {
            $pdo->rollBack();
            apiFail('This course no longer exists; no records were deleted.', 404, 'NOT_FOUND');
        }

        // Inspect the schema for every conventional course reference. This also
        // covers FK cascade columns before a DELETE can remove child records.
        $references = $pdo->query("SELECT c.TABLE_NAME,c.COLUMN_NAME FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME WHERE c.TABLE_SCHEMA=DATABASE() AND t.TABLE_TYPE='BASE TABLE' AND c.TABLE_NAME<>'courses' AND c.COLUMN_NAME IN ('course_id','first_choice_id','second_choice_id')")->fetchAll();
        foreach ($references as $reference) {
            $table = (string) $reference['TABLE_NAME'];
            $column = (string) $reference['COLUMN_NAME'];
            if (!preg_match('/^[a-zA-Z0-9_]+$/', $table) || !preg_match('/^[a-zA-Z0-9_]+$/', $column)) continue;
            $child = $pdo->prepare("SELECT 1 FROM `$table` WHERE `$column`=? LIMIT 1");
            $child->execute([$courseId]);
            if ($child->fetchColumn()) {
                $pdo->rollBack();
                apiFail('This course has linked schedules, enrollments, applications, or certificates. Unpublish it to hide it; no records were deleted.', 409, 'COURSE_IN_USE');
            }
        }

        $delete = $pdo->prepare('DELETE FROM courses WHERE id=?');
        $delete->execute([$courseId]);
        $count = $delete->rowCount();
        $pdo->commit();
        // The private attachment is deliberately retained for owner review.
        apiReply(['data' => null, 'count' => $count]);
    } catch (PDOException $error) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        if ((int) ($error->errorInfo[1] ?? 0) === 1451) {
            apiFail('This course still has linked records. Unpublish it to hide it; no records were deleted.', 409, 'COURSE_IN_USE');
        }
        throw $error;
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $error;
    }
}

function apiDatabaseRequest(PDO $pdo, string $table, array $body, ?array $user): never
{
    if (!preg_match('/^[a-z_]+$/', $table)) {
        apiFail('Invalid collection name.', 400, 'INVALID_TABLE');
    }
    $actual = apiActualTable($pdo, $table);
    $op = (string) ($body['op'] ?? 'select');
    if ($op === 'delete' && $table === 'courses') apiDeleteCourse($pdo, $body, $user);
    if ($op === 'delete' && $table !== 'profiles') apiFail('Permanent deletion is disabled for this collection. No records were deleted.',403,'DELETE_DISABLED');
    if ($op === 'delete' && $table === 'profiles') apiRequireAdmin($user);
    if (in_array($table,['health','student_profiles','admissions'],true) && $op !== 'select') apiFail('Use supported profile and admissions APIs.',403,'PROTECTED_COLLECTION');
    $publicRead = in_array($table, ['courses', 'course_categories', 'course_schedules', 'news', 'gallery', 'careers', 'homecare_services', 'site_settings'], true);
    $publicInsert = in_array($table, ['contact_messages', 'partnership_requests', 'homecare_requests', 'job_applications', 'admission_applications'], true);
    if ($op === 'select') {
        if (!$publicRead && !$user) {
            apiRequireAdmin(null);
        }
        if ($user && $user['role'] !== 'ADMIN') {
            $ownerField = match ($table) {
                'profiles' => 'id',
                'enrollments', 'certificates' => 'student_id',
                'notifications' => 'user_id',
                'admission_applications' => 'user_id',
                default => null,
            };
            if (!$publicRead && (!$ownerField || !apiHasOwnerFilter($body['filters'] ?? [], $ownerField, $user['id']))) {
                apiRequireAdmin($user);
            }
        }
        apiSelect($pdo, $table, $actual, $body, $user);
    }

    if ($op === 'insert' && $publicInsert) {
        apiMutate($pdo, $table, $actual, $op, $body, $user ?? []);
    }
    if ($op === 'insert' || $op === 'update' || $op === 'delete') {
        $studentAllowed = $user
            && $user['role'] === 'STUDENT'
            && (($table === 'profiles' && $op === 'update')
                || ($table === 'enrollments' && $op === 'insert')
                || ($table === 'notifications' && $op === 'update'));
        if (!$studentAllowed) {
            apiRequireAdmin($user);
        }
        apiMutate($pdo, $table, $actual, $op, $body, $user);
    }
    apiRequireAdmin($user);
    if ($op === 'upsert') {
        apiFail('Upsert is not available for this collection.', 501, 'NOT_IMPLEMENTED');
    }
    apiFail('Unsupported database operation.', 400, 'INVALID_OPERATION');
}

function apiHasOwnerFilter(array $filters, string $field, string $userId): bool
{
    foreach ($filters as $filter) {
        if (($filter['field'] ?? null) === $field && (string) ($filter['value'] ?? '') === $userId) {
            return true;
        }
    }
    return false;
}

function apiSelect(PDO $pdo, string $table, string $actual, array $body, ?array $user): never
{
    $columns = apiColumns($pdo, $actual);
    $isProfile = $table === 'profiles';
    $isAudit = $table === 'audit_logs';
    $alias = 't';
    $from = "`$actual` $alias";
    if ($isProfile) {
        $from .= ' LEFT JOIN student_profiles sp ON sp.user_id = t.id';
        $columns = array_values(array_unique(array_merge($columns, ['age', 'gender', 'programme', 'location', 'district', 'province', 'student_number', 'profile_image', 'languages', 'identification_number', 'country'])));
    }
    if ($isAudit) {
        $from .= ' LEFT JOIN health actor_profile ON actor_profile.id = t.user_id';
    }

    $relationSpecs = [];
    $selectText = trim((string) ($body['select'] ?? '*'));
    foreach (preg_split('/,(?![^()]*\))/', $selectText) ?: ['*'] as $expression) {
        if (preg_match('/^(profiles|courses|careers|course_categories)\(([^)]*)\)$/', trim($expression), $match)) {
            $relation = $match[1];
            $wanted = array_values(array_filter(array_map('trim', explode(',', $match[2]))));
            $relationSpecs[$relation] = $wanted ?: ['*'];
        }
    }
    if (isset($relationSpecs['courses']) && $table === 'enrollments') {
        $from .= ' LEFT JOIN courses relation_course ON relation_course.id = t.course_id';
    }
    if (isset($relationSpecs['course_categories']) && $table === 'courses') {
        $from .= ' LEFT JOIN course_categories relation_course_category ON relation_course_category.id = t.category_id';
    }
    if (isset($relationSpecs['careers']) && $table === 'job_applications' && in_array('career_id', $columns, true)) {
        $from .= ' LEFT JOIN careers relation_career ON relation_career.id = t.career_id';
    }
    if (isset($relationSpecs['profiles']) && !$isProfile && !$isAudit) {
        $owner = in_array('student_id', $columns, true) ? 'student_id' : (in_array('user_id', $columns, true) ? 'user_id' : null);
        if ($owner) {
            $from .= " LEFT JOIN health relation_profile ON relation_profile.id = t.`$owner`";
        }
    }

    $params = [];
    $where = [];
    foreach (($body['filters'] ?? []) as $filter) {
        $field = (string) ($filter['field'] ?? '');
        $value = $filter['value'] ?? null;
        $operator = (string) ($filter['op'] ?? 'eq');
        if ($isProfile && in_array($field, ['age', 'sex', 'diploma', 'residence', 'address', 'country'], true)) {
            $mapped = match ($field) {
                'sex' => 'gender', 'diploma' => 'programme', 'residence' => 'location', 'address' => 'district',
                'country' => 'country', default => $field,
            };
            $column = in_array($mapped, $columns, true) && in_array($mapped, ['age', 'gender', 'programme', 'location', 'district', 'province', 'country'], true)
                ? "sp.`$mapped`" : "t.`$mapped`";
        } else {
            $mapped = $isProfile ? apiProfileColumn($field) : ($isAudit ? match ($field) { 'entity' => 'target_type', 'entity_id' => 'target_id', 'actor_id' => 'user_id', default => $field } : $field);
            if (!in_array($mapped, $columns, true)) {
                apiFail("Unknown filter field: $field", 400, 'INVALID_FIELD');
            }
            $column = "t.`$mapped`";
        }

        if ($operator === 'eq') {
            $where[] = "$column = ?";
            $params[] = $value;
        } elseif ($operator === 'is' && $value === null) {
            $where[] = "$column IS NULL";
        } elseif ($operator === 'is') {
            $where[] = "$column = ?";
            $params[] = $value;
        } elseif ($operator === 'in' && is_array($value)) {
            if (!$value) {
                $where[] = '1 = 0';
            } else {
                $where[] = "$column IN (" . implode(',', array_fill(0, count($value), '?')) . ')';
                array_push($params, ...$value);
            }
        } else {
            apiFail('Unsupported filter operation.', 400, 'INVALID_FILTER');
        }
    }
    if (!$user || $user['role'] !== 'ADMIN') {
        if (in_array($table, ['courses', 'news', 'careers'], true) && in_array('is_published', $columns, true)) {
            $where[] = 't.`is_published` = 1';
        }
        if ($table === 'homecare_services' && in_array('is_active', $columns, true)) {
            $where[] = 't.`is_active` = 1';
        }
    }
    if ($user && $user['role'] !== 'ADMIN') {
        $ownerField = match ($table) {
            'profiles' => 'id',
            'enrollments', 'certificates' => 'student_id',
            'notifications' => 'user_id',
            'admission_applications' => 'user_id',
            default => null,
        };
        if ($ownerField && in_array($ownerField, $columns, true)) {
            $where[] = "t.`$ownerField` = ?";
            $params[] = $user['id'];
        }
    }

    $select = [];
    if ($isProfile) {
        $select[] = 't.*';
        foreach (['age', 'gender', 'programme', 'location', 'district', 'province', 'student_number', 'profile_image', 'languages', 'identification_number', 'country'] as $field) {
            $select[] = "sp.`$field` AS `__sp_$field`";
        }
    } elseif ($isAudit) {
        $select[] = 't.*';
        $select[] = 'actor_profile.name AS `__actor_name`';
        $select[] = 'actor_profile.email AS `__actor_email`';
    } else {
        $select[] = 't.*';
    }
    foreach ($relationSpecs as $relation => $fields) {
        $source = match (true) {
            $relation === 'courses' && $table === 'enrollments' => 'relation_course',
            $relation === 'course_categories' && $table === 'courses' => 'relation_course_category',
            $relation === 'careers' && $table === 'job_applications' => 'relation_career',
            $relation === 'profiles' && $isAudit => 'actor_profile',
            $relation === 'profiles' => 'relation_profile',
            default => null,
        };
        if (!$source) {
            continue;
        }
        foreach ($fields as $field) {
            if ($field === '*') {
                continue;
            }
            $allowed = match ($relation) {
                'profiles' => ['id', 'name', 'full_name', 'email'],
                'courses' => ['id', 'title'],
                'careers' => ['id', 'job_title'],
                'course_categories' => ['id', 'name', 'slug'],
                default => [],
            };
            if (!in_array($field, $allowed, true)) {
                apiFail("Unknown related field: $field", 400, 'INVALID_FIELD');
            }
            $profileField = $relation === 'profiles' && $field === 'full_name' ? 'name' : $field;
            $resultField = $field === 'full_name' ? 'full_name' : $field;
            $select[] = "$source.`$profileField` AS `__rel_{$relation}_{$resultField}`";
        }
    }

    $whereSql = $where ? ' WHERE ' . implode(' AND ', $where) : '';
    if (!empty($body['count'])) {
        $countQuery = $pdo->prepare("SELECT COUNT(*) FROM $from$whereSql");
        $countQuery->execute($params);
        $total = (int) $countQuery->fetchColumn();
        if (!empty($body['head'])) {
            apiReply(['data' => [], 'count' => $total]);
        }
    } else {
        $total = null;
    }

    $query = 'SELECT ' . implode(', ', $select) . " FROM $from$whereSql";
    $order = $body['orderBy'] ?? null;
    if (is_array($order) && !empty($order['field'])) {
        $field = (string) $order['field'];
        $mapped = $isProfile ? apiProfileColumn($field) : ($isAudit ? match ($field) { 'entity' => 'target_type', 'entity_id' => 'target_id', 'actor_id' => 'user_id', default => $field } : $field);
        if (in_array($mapped, $columns, true)) {
            $query .= " ORDER BY t.`$mapped` " . (!empty($order['ascending']) ? 'ASC' : 'DESC');
        }
    }
    $limit = filter_var($body['limit'] ?? null, FILTER_VALIDATE_INT);
    if ($limit !== false && $limit !== null) {
        $query .= ' LIMIT ' . max(0, min(500, $limit));
    }
    $statement = $pdo->prepare($query);
    $statement->execute($params);
    $rows = $statement->fetchAll();
    $result = [];
    foreach ($rows as $row) {
        $relations = [];
        foreach ($row as $key => $value) {
            if (str_starts_with($key, '__sp_')) {
                $row[substr($key, 5)] = $value;
                unset($row[$key]);
            } elseif (str_starts_with($key, '__rel_')) {
                if (preg_match('/^__rel_([a-z_]+)_(.+)$/', $key, $match)) {
                    $relationName = $match[1];
                    $fieldName = $match[2];
                    $relations[$relationName][$fieldName] = $value;
                }
                unset($row[$key]);
            } elseif (str_starts_with($key, '__actor_')) {
                $row[substr($key, 7)] = $value;
                unset($row[$key]);
            }
        }
        unset($row['password_hash']);
        if ($table === 'courses' && (!$user || $user['role'] !== 'ADMIN')) {
            unset($row['material_path'], $row['material_name'], $row['material_type'], $row['material_size'], $row['is_material_public']);
        }
        if ($isProfile) {
            $row = apiProfileRow($row);
        }
        if ($isAudit) {
            $row['entity'] = $row['target_type'] ?? null;
            $row['entity_id'] = $row['target_id'] ?? null;
            $row['actor_id'] = isset($row['user_id']) ? (string) $row['user_id'] : null;
            $row['metadata'] = [];
        }
        foreach ($relations as $relationName => $values) {
            if (in_array($relationName, ['courses', 'careers', 'profiles', 'course_categories'], true)) {
                $resultField = $relationName === 'profiles' ? 'profiles' : $relationName;
                $row[$resultField] = array_filter($values, static fn($value) => $value !== null) ? $values : null;
            }
        }
        foreach ($row as $key => $value) {
            if (is_string($value) && ($value[0] ?? '') === '[' || is_string($value) && ($value[0] ?? '') === '{') {
                $decoded = json_decode($value, true);
                if (json_last_error() === JSON_ERROR_NONE) {
                    $row[$key] = $decoded;
                }
            }
        }
        if (isset($row['id'])) {
            $row['id'] = (string) $row['id'];
        }
        $result[] = $row;
    }

    apiReply(['data' => $result, 'count' => $total ?? count($result)]);
}

function apiMutate(PDO $pdo, string $table, string $actual, string $op, array $body, array $user): never
{
    if ($table === 'profiles') {
        apiMutateProfile($pdo, $op, $body, $user);
    }
    if ($table === 'audit_logs' && $op !== 'insert') {
        apiFail('Audit history cannot be changed or deleted.', 403, 'IMMUTABLE_AUDIT_LOG');
    }
    if ($op === 'delete' && $table === 'audit_logs') {
        apiFail('Audit history cannot be deleted.', 403, 'IMMUTABLE_AUDIT_LOG');
    }

    $columns = apiColumns($pdo, $actual);
    $values = $body['values'] ?? [];
    if (!is_array($values)) {
        apiFail('Mutation values must be an object.', 422, 'VALIDATION_ERROR');
    }
    if ($table === 'enrollments' && $op === 'insert' && $user['role'] === 'STUDENT') {
        if ((string) ($values['student_id'] ?? '') !== (string) $user['id']) {
            apiFail('You can only enroll your own account.', 403, 'FORBIDDEN');
        }
        $courseId = filter_var($values['course_id'] ?? null, FILTER_VALIDATE_INT);
        if (!$courseId) {
            apiFail('Choose a valid course.', 422, 'VALIDATION_ERROR');
        }
        $course = $pdo->prepare('SELECT id FROM courses WHERE id = ? AND is_published = 1');
        $course->execute([$courseId]);
        if (!$course->fetch()) {
            apiFail('This course is not available for enrollment.', 422, 'COURSE_UNAVAILABLE');
        }
        $values = array_intersect_key($values, array_flip(['student_id', 'course_id', 'schedule_id', 'application_note']));
        $values['student_id'] = $user['id'];
        $values['course_id'] = $courseId;
        $values['status'] = 'PENDING';
    }
    if ($table === 'notifications' && $op === 'update' && $user['role'] === 'STUDENT') {
        $forbidden = array_diff(array_keys($values), ['read_at']);
        if ($forbidden) {
            apiFail('Students can only mark their own notifications as read.', 403, 'FORBIDDEN');
        }
    }
    $values = apiValidateMutation($pdo,$table,$op,$values,$user);
    $filters = $body['filters'] ?? [];
    $where = [];
    $params = [];
    foreach ($filters as $filter) {
        $field = (string) ($filter['field'] ?? '');
        $operator = (string) ($filter['op'] ?? 'eq');
        if (!in_array($field, $columns, true)) {
            apiFail("Unknown filter field: $field", 400, 'INVALID_FIELD');
        }
        if ($operator === 'eq') {
            $where[] = "`$field` = ?";
            $params[] = $filter['value'] ?? null;
        } elseif ($operator === 'is' && ($filter['value'] ?? null) === null) {
            $where[] = "`$field` IS NULL";
        } elseif ($operator === 'in' && is_array($filter['value'] ?? null) && $filter['value']) {
            $list = $filter['value'];
            $where[] = "`$field` IN (" . implode(',', array_fill(0, count($list), '?')) . ')';
            array_push($params, ...$list);
        } else {
            apiFail('Unsupported mutation filter.', 400, 'INVALID_FILTER');
        }
    }
    if ($table === 'notifications' && $op === 'update' && $user['role'] === 'STUDENT') {
        $where[] = '`user_id` = ?';
        $params[] = $user['id'];
    }

    if ($table === 'audit_logs' && $op === 'insert') {
        $values = [
            'user_id' => $user['id'],
            'action' => (string) ($values['action'] ?? ''),
            'target_type' => (string) ($values['entity'] ?? ''),
            'target_id' => isset($values['entity_id']) ? (int) $values['entity_id'] : null,
            'description' => json_encode($values['metadata'] ?? new stdClass(), JSON_UNESCAPED_SLASHES),
        ];
    }

    if ($op === 'insert') {
        if (array_diff(array_keys($values),$columns)) apiFail('Some fields are unsupported by the database schema.',422,'INVALID_FIELD');
        $values = array_intersect_key($values, array_flip($columns));
        if (!$values) {
            apiFail('No valid fields were provided.', 422, 'VALIDATION_ERROR');
        }
        $names = array_keys($values);
        $sql = 'INSERT INTO `' . $actual . '` (' . implode(',', array_map(static fn($field) => "`$field`", $names)) . ') VALUES (' . implode(',', array_fill(0, count($names), '?')) . ')';
        $statement = $pdo->prepare($sql);
        $statement->execute(array_map('apiDatabaseValue', array_values($values)));
        $id = $pdo->lastInsertId();
        $data = null;
        if (!empty($body['select'])) {
            $select = $pdo->prepare("SELECT * FROM `$actual` WHERE id = ?");
            $select->execute([$id]);
            $data = $select->fetch() ?: null;
        }
        apiReply(['data' => $data, 'count' => 1], 201);
    }

    if (!$where) {
        apiFail('Updates and deletes require at least one filter.', 422, 'FILTER_REQUIRED');
    }
    if ($op === 'update') {
        if ($table === 'audit_logs') {
            apiFail('Audit history is immutable.', 403, 'IMMUTABLE_AUDIT_LOG');
        }
        if (array_diff(array_keys($values),$columns)) apiFail('Some fields are unsupported by the database schema.',422,'INVALID_FIELD');
        $values = array_intersect_key($values, array_flip($columns));
        if (!$values) {
            apiFail('No valid fields were provided.', 422, 'VALIDATION_ERROR');
        }
        $set = implode(',', array_map(static fn($field) => "`$field` = ?", array_keys($values)));
        $statement = $pdo->prepare("UPDATE `$actual` SET $set WHERE " . implode(' AND ', $where));
        $statement->execute([...array_map('apiDatabaseValue', array_values($values)), ...$params]);
        $data = null;
        if (!empty($body['select'])) {
            $select = $pdo->prepare("SELECT * FROM `$actual` WHERE " . implode(' AND ', $where) . ' LIMIT 1');
            $select->execute($params);
            $data = $select->fetch() ?: null;
        }
        apiReply(['data' => $data, 'count' => $statement->rowCount()]);
    }
    if ($op === 'delete') {
        $statement = $pdo->prepare("DELETE FROM `$actual` WHERE " . implode(' AND ', $where));
        $statement->execute($params);
        apiReply(['data' => null, 'count' => $statement->rowCount()]);
    }
    apiFail('Unsupported database operation.', 400, 'INVALID_OPERATION');
}

function apiDatabaseValue(mixed $value): mixed
{
    return is_array($value) || is_object($value) ? json_encode($value, JSON_UNESCAPED_SLASHES) : $value;
}

function apiMutateProfile(PDO $pdo, string $op, array $body, array $user): never
{
    $values = $body['values'] ?? [];
    $filters = $body['filters'] ?? [];
    if ($op === 'insert') {
        $required = ['id', 'full_name', 'email'];
        foreach ($required as $field) {
            if (empty($values[$field])) {
                apiFail("Profile field $field is required.", 422, 'VALIDATION_ERROR');
            }
        }
        if ((string) $values['id'] !== (string) $user['id'] && $user['role'] !== 'ADMIN') {
            apiRequireAdmin($user);
        }
        $parts = preg_split('/\s+/', trim((string) $values['full_name']), 2) ?: [];
        $first = $parts[0] ?? 'Student';
        $last = $parts[1] ?? 'User';
        $pdo->beginTransaction();
        try {
            $insert = $pdo->prepare("INSERT INTO health (first_name,last_name,email,phone,password_hash,role,email_verified,name,status) VALUES (?,?,?,?,?,'student',1,?,'active')");
            $insert->execute([$first, $last, $values['email'], $values['phone'] ?? null, password_hash(bin2hex(random_bytes(24)), PASSWORD_DEFAULT), trim((string) $values['full_name'])]);
            $id = (int) $pdo->lastInsertId();
            $pdo->prepare('INSERT INTO student_profiles (user_id) VALUES (?)')->execute([$id]);
            $pdo->commit();
        } catch (Throwable $error) {
            $pdo->rollBack();
            throw $error;
        }
        apiReply(['data' => apiUser($pdo, $id), 'count' => 1], 201);
    }

    $id = null;
    foreach ($filters as $filter) {
        if (($filter['field'] ?? null) === 'id' && ($filter['op'] ?? 'eq') === 'eq') {
            $id = (string) ($filter['value'] ?? '');
            break;
        }
    }
    if ($id === null || $id === '') {
        apiFail('Profile updates and deletes require an id filter.', 422, 'FILTER_REQUIRED');
    }
    if ($op === 'delete' && $user['role'] !== 'ADMIN') {
        apiRequireAdmin($user);
    }
    if ((string) $user['id'] !== $id && $user['role'] !== 'ADMIN') {
        apiRequireAdmin($user);
    }
    $pdo->beginTransaction();
    $pdo->query("SELECT id FROM health WHERE LOWER(role)='admin' ORDER BY id FOR UPDATE")->fetchAll();
    $target = apiUser($pdo, (int) $id);
    if (!$target) {
        $pdo->rollBack();
        apiReply(['data' => null, 'count' => 0]);
    }
    if ($op === 'delete') {
        if ($target['role'] !== 'STUDENT') {
            $pdo->rollBack();
            apiFail('Only student accounts can be deleted from the Admin Dashboard.', 403, 'FORBIDDEN');
        }
        $pdo->prepare('DELETE FROM health WHERE id = ?')->execute([(int) $id]);
        $pdo->commit();
        apiReply(['data' => null, 'count' => 1]);
    }

    if ($user['role'] !== 'ADMIN') {
        $selfProfileFields = ['full_name', 'phone', 'age', 'sex', 'diploma', 'residence', 'address', 'country', 'avatar_url', 'avatar_path', 'updated_at'];
        $forbidden = array_diff(array_keys($values), $selfProfileFields);
        if ($forbidden) {
            apiFail('You cannot change account roles, approval status, or administrator-only fields.', 403, 'FORBIDDEN');
        }
    }
    if ($target['role']==='ADMIN' && ((isset($values['role']) && strtoupper((string)$values['role'])!=='ADMIN') || !empty($values['is_archived']) || (isset($values['request_status']) && !in_array(strtoupper((string)$values['request_status']),['ACTIVE','APPROVED'],true)))) {
        $adminCount = (int) $pdo->query("SELECT COUNT(*) FROM health WHERE LOWER(role) = 'admin' AND is_archived=0 AND email_verified=1 AND UPPER(status) IN ('ACTIVE','APPROVED')")->fetchColumn();
        if ($adminCount <= 1) {
            apiFail('The last administrator cannot be demoted.', 409, 'LAST_ADMIN');
        }
    }

    apiValidateProfile($values);
    $healthMap = ['full_name' => 'name', 'phone' => 'phone', 'role' => 'role', 'request_status' => 'status', 'is_archived' => 'is_archived', 'updated_at' => 'updated_at'];
    $studentMap = ['age' => 'age', 'sex' => 'gender', 'diploma' => 'programme', 'residence' => 'location', 'address' => 'district', 'country' => 'country', 'languages' => 'languages', 'identification_number' => 'identification_number', 'avatar_url' => 'profile_image', 'avatar_path' => 'profile_image'];
    $healthValues = [];
    $studentValues = [];
    foreach ($values as $field => $value) {
        if (isset($healthMap[$field])) {
            if ($field === 'role' && $user['role'] !== 'ADMIN') {
                apiFail('Only administrators can change account roles.', 403, 'FORBIDDEN');
            }
            $healthValues[$healthMap[$field]] = match ($field) {
                'role' => strtolower((string) $value),
                'is_archived' => (int) (bool) $value,
                default => $value,
            };
        }
        if (isset($studentMap[$field])) {
            $studentValues[$studentMap[$field]] = $value;
        }
    }
    if ($healthValues) {
        $set = implode(',', array_map(static fn($field) => "`$field` = ?", array_keys($healthValues)));
        $pdo->prepare("UPDATE health SET $set WHERE id = ?")->execute([...array_values($healthValues), (int) $id]);
    }
    if ($studentValues) {
        $set = implode(',', array_map(static fn($field) => "`$field` = ?", array_keys($studentValues)));
        $pdo->prepare("UPDATE student_profiles SET $set WHERE user_id = ?")->execute([...array_values($studentValues), (int) $id]);
    }
    $pdo->commit();
    apiReply(['data' => apiUser($pdo, (int) $id), 'count' => 1]);
}

function apiRpcRequest(PDO $pdo, string $name, array $body, ?array $user): never
{
    if ($name === 'write_audit_log') {
        apiRequireAdmin($user);
        $insert = $pdo->prepare('INSERT INTO audit_logs (user_id, action, target_type, target_id, description) VALUES (?, ?, ?, ?, ?)');
        $insert->execute([
            $user['id'],
            (string) ($body['p_action'] ?? 'UNKNOWN'),
            (string) ($body['p_entity'] ?? 'system'),
            $body['p_entity_id'] ?? null,
            json_encode($body['p_metadata'] ?? new stdClass(), JSON_UNESCAPED_SLASHES),
        ]);
        apiReply(['data' => null]);
    }
    if ($name === 'lookup_admission_application') {
        apiRateLimit($pdo,'admission-lookup',20);
        $query=$pdo->prepare('SELECT reference,full_name,status,status_note,first_choice_title,second_choice_title,submitted_at,updated_at FROM admission_applications WHERE reference=? AND email=? LIMIT 1');
        $query->execute([strtoupper(trim((string)($body['p_reference'] ?? ''))),strtolower(trim((string)($body['p_email'] ?? '')))]);
        apiReply(['data'=>$query->fetchAll()]);
    }
    if ($name === 'verify_certificate') {
        apiRateLimit($pdo,'certificate-lookup',60);
        $code = trim((string) ($body['p_code'] ?? ''));
        $query = $pdo->prepare("SELECT c.certificate_number,h.name AS holder_name,co.title AS course_title,c.issue_date,c.status FROM certificates c JOIN health h ON h.id=c.student_id JOIN courses co ON co.id=c.course_id WHERE (c.verification_code = ? OR c.certificate_number = ?) AND c.status='VALID' LIMIT 1");
        $query->execute([$code, $code]);
        $certificate = $query->fetch() ?: null;
        apiReply(['data' => $certificate ? [$certificate] : []]);
    }
    apiFail('This function is not available in the local API.', 404, 'UNKNOWN_FUNCTION');
}
