<?php
declare(strict_types=1);

// Fila temporária. O PHP só recebe uma capacidade de transporte e envelopes cifrados.
function apiCall(array $req, int $now): never
{
    $cap=$req['cap']??null;
    $op=$req['op']??null;
    check(validId($cap) && in_array($op,['submit','poll','reply','result'],true));
    $item=$req['item']??[];
    $id=$op==='poll'?'':($item['id']??$req['id']??'');
    if ($op!=='poll') check(is_string($id) && preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/D',$id)===1);
    if ($op==='submit'||$op==='reply') {
        check(is_array($item) && count($item)===4 && isset($item['id']) && is_int($item['at']??null)
            && $item['at']>=$now-120000 && $item['at']<=$now+15000);
        binary($item['iv']??null,12);
        $box=$item['box']??null;
        check(is_string($box) && strlen($box)<=22000 && strlen($box)>=24 && base64_decode($box,true)!==false);
    }
    if ($op==='submit'||$op==='reply') checkDisk();
    $slot=hash('sha256',$cap);
    $result=null;
    // Quantidade limitada de arquivos com trava e limpeza durante o acesso.
    segment('api-'.substr($slot,0,3),function(array &$rows) use ($slot,$id,$op,$item,$now,&$result) {
        foreach ($rows as $key=>$queue) {
            foreach ($queue as $uid=>$entry) {
                if ($entry['request']['at']<$now-120000) unset($rows[$key][$uid]);
            }
            if (!$rows[$key]) unset($rows[$key]);
        }
        $entry=$rows[$slot][$id]??null;
        if ($op==='submit') {
            if ($entry) {check($entry['request']===$item,409);return;}
            check(count($rows[$slot]??[])<64 && (isset($rows[$slot])||count($rows)<16),429);
            $rows[$slot][$id]=['request'=>$item];
        } elseif ($op==='poll') {
            foreach ($rows[$slot]??[] as $entry) {
                if (!isset($entry['reply'])) {$result=$entry['request'];break;}
            }
        } elseif ($op==='reply') {
            check($entry && $entry['request']['at']===$item['at'],409);
            if (isset($entry['reply'])) {check($entry['reply']===$item,409);return;}
            $rows[$slot][$id]['reply']=$item;
        } else {
            $result=$entry['reply']??null;
        }
    });
    reply(200,['service'=>'zy-api-1','item'=>$result]);
}
