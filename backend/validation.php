<?php
declare(strict_types=1);

function apiValidateProfile(array $values): void
{
    foreach ($values as $key=>$value) {
        if (is_array($value) || is_object($value)) apiFail('Invalid profile value.',422,'VALIDATION_ERROR');
        if (is_string($value) && strlen($value)>180) apiFail('Profile fields must not exceed 180 characters.',422,'VALIDATION_ERROR');
    }
    if (isset($values['full_name']) && (trim((string)$values['full_name'])==='' || strlen($values['full_name'])>160)) apiFail('Enter a name up to 160 characters.',422,'VALIDATION_ERROR');
    if (isset($values['age']) && $values['age']!=='' && (!filter_var($values['age'],FILTER_VALIDATE_INT) || $values['age']<1 || $values['age']>120)) apiFail('Invalid age.',422,'VALIDATION_ERROR');
    if (isset($values['sex']) && !in_array($values['sex'],['FEMALE','MALE','OTHER'],true)) apiFail('Invalid sex.',422,'VALIDATION_ERROR');
    if (isset($values['role']) && !in_array(strtoupper((string)$values['role']),['ADMIN','STUDENT'],true)) apiFail('Invalid role.',422,'VALIDATION_ERROR');
    if (isset($values['request_status']) && !in_array(strtoupper((string)$values['request_status']),['ACTIVE','APPROVED','PENDING','REJECTED','SUSPENDED'],true)) apiFail('Invalid account status.',422,'VALIDATION_ERROR');
    if (isset($values['phone']) && $values['phone']!=='' && !preg_match('/^\+\d{8,15}$/',(string)$values['phone'])) apiFail('Invalid phone number.',422,'VALIDATION_ERROR');
}

function apiValidateMutation(PDO $pdo,string $table,string $op,array $values,array $user): array
{
    if ($table==='site_settings' && array_key_exists('value',$values) && !is_array($values['value']) && !is_object($values['value'])) {
        apiFail('Site setting values must be JSON objects or arrays.',422,'VALIDATION_ERROR');
    }

    $public = [
        'contact_messages'=>['name','email','phone','subject','message'],
        'partnership_requests'=>['organization_name','contact_person','email','phone','partnership_type','message'],
        'homecare_requests'=>['name','phone','email','service_id','preferred_date','location','message','attachment_path','attachment_name'],
        'job_applications'=>['career_id','full_name','email','phone','cover_message','resume_url','resume_path','resume_name','resume_type','resume_size'],
        'admission_applications'=>['reference','user_id','full_name','email','phone','date_of_birth','sex','nationality','residence','address','education_level','institution','graduation_year','languages','personal_statement','first_choice_id','first_choice_title','second_choice_id','second_choice_title','documents','status'],
    ];
    if ($op==='insert' && isset($public[$table]) && ($user['role'] ?? '')!=='ADMIN') {
        apiRateLimit($pdo,'public-form:'.$table,15);
        if (array_diff(array_keys($values),$public[$table])) apiFail('Unsupported form fields.',422,'VALIDATION_ERROR');
        $values=array_intersect_key($values,array_flip($public[$table]));
        if ($table==='admission_applications') {
            $values['user_id']=$user['id'] ?? null;
            $values['status']='SUBMITTED';
            $values['reference']='CPGH-ADM-'.gmdate('Y').'-'.strtoupper(bin2hex(random_bytes(8)));
        } elseif ($table==='contact_messages' || $table==='partnership_requests') $values['status']='NEW';
    }
    $required=[
        'contact_messages'=>['name','email','subject','message'],
        'partnership_requests'=>['organization_name','contact_person','email','partnership_type','message'],
        'homecare_requests'=>['name','phone','location'],
        'job_applications'=>['full_name','email','cover_message'],
        'admission_applications'=>['full_name','email','phone','first_choice_id'],
    ];
    if ($op==='insert') foreach($required[$table] ?? [] as $field) if (!isset($values[$field]) || trim((string)$values[$field])==='') apiFail('Missing required field: '.$field,422,'VALIDATION_ERROR');
    if (isset($values['email']) && $values['email']!=='' && !filter_var($values['email'],FILTER_VALIDATE_EMAIL)) apiFail('Invalid email.',422,'VALIDATION_ERROR');
    if (isset($values['phone']) && $values['phone']!=='' && !preg_match('/^\+?[0-9 ()-]{7,32}$/',(string)$values['phone'])) apiFail('Invalid phone.',422,'VALIDATION_ERROR');
    if ($table==='admission_applications') {
        if (isset($values['status']) && !in_array($values['status'],['DRAFT','SUBMITTED','UNDER_REVIEW','ADDITIONAL_INFO_REQUIRED','ACCEPTED','REJECTED'],true)) apiFail('Invalid admissions status.',422,'VALIDATION_ERROR');
        if ($op==='insert') {
            foreach (['first','second'] as $choice) {
                if (empty($values[$choice.'_choice_id'])) continue;
                $q=$pdo->prepare('SELECT title FROM courses WHERE id=? AND is_published=1');$q->execute([$values[$choice.'_choice_id']]);$title=$q->fetchColumn();
                if (!$title) apiFail('Choose an available programme.',422,'VALIDATION_ERROR');
                $values[$choice.'_choice_title']=$title;
            }
            $values['documents']=$values['documents'] ?? [];
            if (!is_array($values['documents']) || count($values['documents'])>10) apiFail('Invalid documents.',422,'VALIDATION_ERROR');
            foreach($values['documents'] as $doc) {
                if (!is_array($doc) || !isset($doc['path'])) apiFail('Invalid document.',422,'VALIDATION_ERROR');
                $q=$pdo->prepare("SELECT * FROM private_files WHERE bucket='admission-files' AND path=?");$q->execute([$doc['path']]);$f=$q->fetch();
                if (!$f || !apiFileAllowed($pdo,$f,$user ?: null,true)) apiFail('Document access denied.',403,'FORBIDDEN');
            }
        }
    }
    foreach (['resume_path'=>'career-files','attachment_path'=>'homecare-files'] as $field=>$bucket) if (!empty($values[$field])) {
        $q=$pdo->prepare('SELECT * FROM private_files WHERE bucket=? AND path=?');$q->execute([$bucket,$values[$field]]);$f=$q->fetch();
        if (!$f || !apiFileAllowed($pdo,$f,$user ?: null,true)) apiFail('File access denied.',403,'FORBIDDEN');
    }
    $columns=$pdo->prepare('SELECT COLUMN_NAME,DATA_TYPE,CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?');$columns->execute([$table]);
    foreach($columns as $column) {
        $key=$column['COLUMN_NAME']; if (!array_key_exists($key,$values) || $values[$key]===null) continue;
        $value=$values[$key];
        if (is_string($value) && $column['CHARACTER_MAXIMUM_LENGTH'] && mb_strlen($value)>$column['CHARACTER_MAXIMUM_LENGTH']) apiFail('Field too long: '.$key,422,'VALIDATION_ERROR');
        if (in_array($column['DATA_TYPE'],['date','datetime','timestamp'],true) && $value!=='' && strtotime((string)$value)===false) apiFail('Invalid date: '.$key,422,'VALIDATION_ERROR');
        if (in_array($column['DATA_TYPE'],['bigint','int','tinyint','decimal'],true) && !is_bool($value) && !is_numeric($value)) apiFail('Invalid number: '.$key,422,'VALIDATION_ERROR');
        if ((is_array($value)||is_object($value)) && !in_array($key,['documents','objectives','requirements','value','metadata'],true)) apiFail('Invalid field value.',422,'VALIDATION_ERROR');
    }
    return $values;
}
