<?php
declare(strict_types=1);

function apiPrivateRoot(): string
{
    $root = appConfig()['private_storage'];
    if ($root === '' || !is_dir($root) || !is_writable($root)) apiFail('Private storage is not configured.',503,'STORAGE_UNAVAILABLE');
    $real = realpath($root);
    $public = realpath($_SERVER['DOCUMENT_ROOT'] ?? __DIR__);
    $normalize = static fn(string $v): string => strtolower(str_replace('\\','/',rtrim($v,'/\\'))) . '/';
    foreach (array_filter([$public,realpath(__DIR__ . '/..')]) as $webRoot) {
        if (str_starts_with($normalize($real),$normalize($webRoot))) apiFail('Private storage must be outside the web root.',503,'UNSAFE_STORAGE');
    }
    return $real;
}

function apiGuestHash(): ?string
{
    $token = $_SERVER['HTTP_X_UPLOAD_TOKEN'] ?? '';
    return preg_match('/^[a-f0-9]{64}$/',$token) ? hash('sha256',$token) : null;
}

function apiFileAllowed(PDO $pdo, array $file, ?array $user, bool $write = false): bool
{
    if (($user['role'] ?? '') === 'ADMIN') return true;
    if ($user && (string)$file['owner_id'] === (string)$user['id']) return true;
    if (!$file['owner_id'] && $file['guest_hash'] && apiGuestHash() && hash_equals($file['guest_hash'],apiGuestHash())) return true;
    if (!$write && $user && $file['bucket']==='course-files') {
        $q=$pdo->prepare("SELECT 1 FROM courses c JOIN enrollments e ON e.course_id=c.id WHERE c.material_path=? AND e.student_id=? AND e.status IN ('APPROVED','COMPLETED') LIMIT 1");
        $q->execute([$file['path'],$user['id']]); if ($q->fetch()) return true;
    }
    if (!$write && $user && $file['bucket']==='certificates') {
        $q=$pdo->prepare('SELECT 1 FROM certificates WHERE file_path=? AND student_id=? LIMIT 1');
        $q->execute([$file['path'],$user['id']]); if ($q->fetch()) return true;
    }
    return false;
}

function apiUploadedFileType(string $temporaryPath, string $originalName, string $detectedMime, string $bucket): ?array
{
    $extension = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));
    if ($bucket !== 'course-files') {
        $extensions = ['application/pdf' => 'pdf', 'image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'];
        if (!isset($extensions[$detectedMime])) return null;
        if (str_starts_with($detectedMime, 'image/')) {
            $image = @getimagesize($temporaryPath);
            if (!$image || ($image['mime'] ?? '') !== $detectedMime) return null;
        }
        return ['mime' => $detectedMime, 'extension' => $extensions[$detectedMime]];
    }

    $signature = (string) @file_get_contents($temporaryPath, false, null, 0, 8);
    $rules = [
        'pdf' => ['application/pdf', '%PDF-'],
        'jpg' => ['image/jpeg', null], 'jpeg' => ['image/jpeg', null],
        'png' => ['image/png', null], 'webp' => ['image/webp', null],
        'doc' => ['application/msword', "\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1"],
        'ppt' => ['application/vnd.ms-powerpoint', "\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1"],
        'docx' => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'PK'],
        'pptx' => ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'PK'],
        'zip' => ['application/zip', 'PK'],
    ];
    if (!isset($rules[$extension])) return null;

    [$canonicalMime, $requiredSignature] = $rules[$extension];
    if (in_array($extension, ['jpg', 'jpeg', 'png', 'webp'], true)) {
        $image = @getimagesize($temporaryPath);
        $imageTypes = ['jpg' => IMAGETYPE_JPEG, 'jpeg' => IMAGETYPE_JPEG, 'png' => IMAGETYPE_PNG, 'webp' => IMAGETYPE_WEBP];
        if (!$image || ($image[2] ?? null) !== $imageTypes[$extension] || ($image['mime'] ?? '') !== $canonicalMime) return null;
    } elseif ($extension === 'pdf') {
        if ($detectedMime !== 'application/pdf' || !str_starts_with($signature, $requiredSignature)) return null;
    } elseif (in_array($extension, ['doc', 'ppt'], true)) {
        if (!str_starts_with($signature, $requiredSignature)) return null;
    } elseif (!str_starts_with($signature, 'PK')) {
        return null;
    }

    return ['mime' => $canonicalMime, 'extension' => $extension === 'jpeg' ? 'jpg' : $extension];
}

function apiFileRequest(PDO $pdo, string $method, array $body, ?array $user): never
{
    $bucket=(string)($_GET['bucket'] ?? $body['bucket'] ?? $_POST['bucket'] ?? '');
    $buckets=['course-files','certificates','gallery','career-files','profile-images','homecare-files','admission-files'];
    if (!in_array($bucket,$buckets,true)) apiFail('Invalid storage bucket.',422,'VALIDATION_ERROR');
    $root=apiPrivateRoot();
    if ($method==='POST' && isset($_FILES['file'])) {
        apiRateLimit($pdo,'file-upload',30);
        if (in_array($bucket,['course-files','certificates','gallery'],true)) apiRequireAdmin($user);
        if ($bucket==='profile-images' && !$user) apiRequireAdmin(null);
        if (!$user && !apiGuestHash()) apiFail('An upload token is required.',401,'UNAUTHENTICATED');
        $f=$_FILES['file'];
        $maxBytes = $bucket === 'course-files' ? 25 * 1024 * 1024 : 10 * 1024 * 1024;
        if ($f['error']!==UPLOAD_ERR_OK || $f['size']<1 || $f['size']>$maxBytes || !is_uploaded_file($f['tmp_name'])) apiFail('Choose a valid file within the upload size limit.',422,'INVALID_FILE');
        $detectedMime=(new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']);
        $type=is_string($detectedMime) ? apiUploadedFileType($f['tmp_name'],(string)$f['name'],$detectedMime,$bucket) : null;
        if (!$type || ($bucket==='profile-images' && !str_starts_with($type['mime'],'image/'))) apiFail('Use an accepted PDF, image, Word, PowerPoint, or ZIP file.',422,'INVALID_FILE_TYPE');
        $mime=$type['mime'];
        $path=bin2hex(random_bytes(24)).'.'.$type['extension']; $disk=bin2hex(random_bytes(32));
        $basename=basename((string)$f['name']);
        $name=substr(trim(preg_replace('/[^a-zA-Z0-9._ -]/','_',preg_replace('/[\x00-\x1F\x7F]/','',$basename)) ?? ''),0,200);
        if ($name==='') $name='course-material.'.$type['extension'];
        if (!move_uploaded_file($f['tmp_name'],$root.DIRECTORY_SEPARATOR.$disk)) apiFail('Upload could not be saved.',500,'STORAGE_ERROR');
        @chmod($root.DIRECTORY_SEPARATOR.$disk,0600);
        try { $pdo->prepare('INSERT INTO private_files(bucket,path,disk_name,owner_id,guest_hash,original_name,mime,size) VALUES (?,?,?,?,?,?,?,?)')->execute([$bucket,$path,$disk,$user['id'] ?? null,$user ? null : apiGuestHash(),$name,$mime,$f['size']]); }
        catch(Throwable $e) { unlink($root.DIRECTORY_SEPARATOR.$disk); throw $e; }
        apiReply(['data'=>['path'=>$path,'name'=>$name,'type'=>$mime,'size'=>(int)$f['size']]],201);
    }
    $path=(string)($_GET['path'] ?? $body['path'] ?? '');
    if (strlen($path)>240 || $path==='' || str_contains($path,'..') || str_contains($path,'\\') || str_starts_with($path,'/')) apiFail('Invalid file path.',422,'INVALID_PATH');
    $q=$pdo->prepare('SELECT * FROM private_files WHERE bucket=? AND path=?'); $q->execute([$bucket,$path]); $file=$q->fetch();
    if (!$file || !apiFileAllowed($pdo,$file,$user,$method!=='GET')) apiFail('File is unavailable.',403,'FORBIDDEN');
    $disk=$root.DIRECTORY_SEPARATOR.$file['disk_name'];
    if ($method==='GET') {
        if (!is_file($disk)) apiFail('File is unavailable.',404,'NOT_FOUND');
        header('Content-Type: '.$file['mime']); header('Content-Length: '.filesize($disk));
        header('Content-Disposition: inline; filename="'.str_replace('"','_',$file['original_name']).'"');
        header('X-Content-Type-Options: nosniff'); header("Content-Security-Policy: sandbox; default-src 'none'");
        header('Cache-Control: private, no-store'); readfile($disk); exit;
    }
    if (($body['action'] ?? '')==='move') {
        $to=(string)($body['to'] ?? '');
        if (!preg_match('#^[a-zA-Z0-9][a-zA-Z0-9/._-]{0,239}$#',$to) || str_contains($to,'..')) apiFail('Invalid destination.',422,'INVALID_PATH');
        $pdo->prepare('UPDATE private_files SET path=? WHERE id=?')->execute([$to,$file['id']]); apiReply(['data'=>['path'=>$to]]);
    }
    if (($body['action'] ?? '')==='delete') {
        // Keep metadata if a filesystem failure prevents deletion.
        if (is_file($disk) && !unlink($disk)) apiFail('File could not be removed.',500,'STORAGE_ERROR');
        $pdo->prepare('DELETE FROM private_files WHERE id=?')->execute([$file['id']]); apiReply(['ok'=>true]);
    }
    apiFail('Invalid file action.',422,'INVALID_OPERATION');
}

function apiCourseMaterialRequest(PDO $pdo, ?array $user): never
{
    $slug = trim((string) ($_GET['slug'] ?? ''));
    if ($slug === '' || strlen($slug) > 180 || !preg_match('/^[a-z0-9]+(?:-[a-z0-9]+)*$/', $slug)) {
        apiFail('A valid course slug is required.', 422, 'VALIDATION_ERROR');
    }
    $query = $pdo->prepare('SELECT id,material_path,material_name,material_type,material_size,is_material_public FROM courses WHERE slug=? AND is_published=1 LIMIT 1');
    $query->execute([$slug]);
    $course = $query->fetch();
    if (!$course) apiFail('Course material is unavailable.', 404, 'NOT_FOUND');
    $infoOnly = (string) ($_GET['info'] ?? '') === '1';
    $path = (string) ($course['material_path'] ?? '');
    if ($path === '') {
        if ($infoOnly) apiReply(['available' => false, 'restricted' => false]);
        apiFail('Course material is unavailable.', 404, 'NOT_FOUND');
    }
    if (strlen($path) > 240 || str_contains($path, '..') || str_contains($path, '\\') || str_starts_with($path, '/')) {
        apiFail('Course material is unavailable.', 404, 'NOT_FOUND');
    }
    $fileQuery = $pdo->prepare("SELECT * FROM private_files WHERE bucket='course-files' AND path=? LIMIT 1");
    $fileQuery->execute([$path]);
    $file = $fileQuery->fetch();
    if (!$file) {
        if ($infoOnly) apiReply(['available' => false, 'restricted' => false]);
        apiFail('Course material is unavailable.', 404, 'NOT_FOUND');
    }
    $isPublic = (bool) $course['is_material_public'];
    if (!$isPublic && !apiFileAllowed($pdo, $file, $user, false)) {
        if ($infoOnly) apiReply(['available' => false, 'restricted' => true]);
        apiFail('Course material is restricted to enrolled learners.', 403, 'FORBIDDEN');
    }

    $root = apiPrivateRoot();
    $diskName = (string) ($file['disk_name'] ?? '');
    if (!preg_match('/^[a-f0-9]{64}$/', $diskName)) apiFail('Course material is unavailable.', 404, 'NOT_FOUND');
    $diskPath = $root . DIRECTORY_SEPARATOR . $diskName;
    $realDiskPath = realpath($diskPath);
    $normalizedRoot = strtolower(str_replace('\\', '/', rtrim($root, '/\\'))) . '/';
    $normalizedFile = is_string($realDiskPath) ? strtolower(str_replace('\\', '/', $realDiskPath)) : '';
    if (!$realDiskPath || !is_file($realDiskPath) || !str_starts_with($normalizedFile, $normalizedRoot)) {
        if ($infoOnly) apiReply(['available' => false, 'restricted' => false]);
        apiFail('Course material is unavailable.', 404, 'NOT_FOUND');
    }

    $name = (string) ($course['material_name'] ?: $file['original_name']);
    $name = trim(preg_replace('/[\r\n\x00-\x1F\x7F]/', '_', basename($name)) ?? '');
    if ($name === '') $name = 'course-material';
    $mime = (string) ($file['mime'] ?? 'application/octet-stream');
    if ($infoOnly) {
        apiReply(['available' => true, 'restricted' => false, 'name' => $name, 'type' => $mime, 'size' => (int) $file['size'], 'canPreview' => $mime === 'application/pdf']);
    }

    $download = (string) ($_GET['download'] ?? '') === '1';
    $asciiName = preg_replace('/[^A-Za-z0-9._-]/', '_', $name) ?: 'course-material';
    $disposition = $download || $mime !== 'application/pdf' ? 'attachment' : 'inline';
    while (ob_get_level() > 0) ob_end_clean();
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . (string) filesize($realDiskPath));
    header('Content-Disposition: ' . $disposition . '; filename="' . str_replace('"', '_', $asciiName) . '"; filename*=UTF-8\'\'' . rawurlencode($name));
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: sandbox; default-src 'none'");
    header('Cache-Control: private, no-store');
    readfile($realDiskPath);
    exit;
}
