<?php
declare(strict_types=1);

namespace Zypay;

/** Cliente PHP para integrações de servidor. Nunca publique sua credencial no código. */
final class Client
{
    private string $cap;
    private string $key;
    public function __construct(private string $url, string $credential)
    {
        $parts = parse_url($url);
        $local = in_array($parts['host'] ?? '', ['localhost','127.0.0.1','[::1]'], true);
        if (!$parts || !isset($parts['host'], $parts['scheme']) ||
            ($parts['scheme'] !== 'https' && !($local && $parts['scheme'] === 'http')) ||
            array_intersect_key($parts, array_flip(['query','fragment','user','pass'])) ||
            !preg_match('~/(api/index|bootstrap)\.php$~D', $parts['path'] ?? '') ||
            !preg_match('/^zy2_[a-f0-9]{64}$/D', $credential)) {
            throw new \InvalidArgumentException('Confira o endpoint completo e a credencial do Zypay.');
        }
        $this->cap = hash('sha256', self::json(['Zypay/API/1',$credential,'queue']));
        $this->key = hash('sha256', self::json(['Zypay/API/1',$credential,'messages']), true);
    }
    private static function json(array $v): string
    {
        return json_encode($v, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    }
    private function post(string $op, array $data): ?array
    {
        $ch = curl_init($this->url);
        $body = '';
        curl_setopt_array($ch, [
            CURLOPT_POST=>true, CURLOPT_RETURNTRANSFER=>true, CURLOPT_FOLLOWLOCATION=>false,
            CURLOPT_SSL_VERIFYPEER=>true, CURLOPT_SSL_VERIFYHOST=>2,
            CURLOPT_WRITEFUNCTION=>static function ($curl, string $chunk) use (&$body): int {
                if (strlen($body) + strlen($chunk) > 32768) return 0;
                $body .= $chunk;
                return strlen($chunk);
            },
            CURLOPT_CONNECTTIMEOUT=>5, CURLOPT_TIMEOUT=>12, CURLOPT_PROTOCOLS=>CURLPROTO_HTTP|CURLPROTO_HTTPS,
            CURLOPT_HTTPHEADER=>['Content-Type: application/json'],
            CURLOPT_POSTFIELDS=>self::json(['zyApi'=>1,'cap'=>$this->cap,'op'=>$op]+$data)
        ]);
        $ok = curl_exec($ch);
        $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        if ($ok===false || $status!==200) throw new \RuntimeException("API HTTP $status");
        $response = json_decode($body,true,8,JSON_THROW_ON_ERROR);
        if (($response['service']??'')!=='zy-api-1') throw new \RuntimeException('Servidor incompatível.');
        return $response['item']??null;
    }
    public function request(string $action, array $params=[], ?string $key=null): array
    {
        $uuid = random_bytes(16);
        $uuid[6] = chr((ord($uuid[6])&15)|64);
        $uuid[8] = chr((ord($uuid[8])&63)|128);
        $id = vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($uuid),4));
        $at = (int)floor(microtime(true)*1000);
        $aad = fn($type)=>self::json(['zy-api-1',$this->url,$this->cap,$type,$id,$at]);
        $iv = random_bytes(12);
        $message = self::json(['action'=>$action,'params'=>(object)$params,'key'=>$key]);
        if (strlen($message)>16000) throw new \InvalidArgumentException('Pedido muito grande.');
        $sealed = openssl_encrypt($message,'aes-256-gcm',$this->key,OPENSSL_RAW_DATA,$iv,$tag,$aad('request'),16);
        if ($sealed===false) throw new \RuntimeException('Falha ao cifrar pedido.');
        $this->post('submit',['item'=>['id'=>$id,'at'=>$at,'iv'=>base64_encode($iv),'box'=>base64_encode($sealed.$tag)]]);
        while (microtime(true)*1000-$at<105000) {
            sleep(1);
            $reply = $this->post('result',['id'=>$id]);
            if (!$reply) continue;
            $raw = base64_decode($reply['box']??'',true);
            $nonce = base64_decode($reply['iv']??'',true);
            if (($reply['id']??null)!==$id || ($reply['at']??null)!==$at || !$raw || !$nonce ||
                strlen($nonce)!==12 || strlen($raw)<17) throw new \RuntimeException('Resposta inválida.');
            $plain = openssl_decrypt(substr($raw,0,-16),'aes-256-gcm',$this->key,OPENSSL_RAW_DATA,
                $nonce,substr($raw,-16),$aad('response'));
            if ($plain===false) throw new \RuntimeException('Resposta não autenticada.');
            $result = json_decode($plain,true,16,JSON_THROW_ON_ERROR);
            if (empty($result['ok'])) throw new \RuntimeException($result['message']??'Recusado',$result['status']??422);
            return $result['data'];
        }
        throw new \RuntimeException('Sem resposta. Consulte a mesma operação antes de repetir.');
    }
}
