// Companion endpoints: /rest/$singleton/MobileCompanion/{function}
// Contract: docs/protocol/companion-contract.md
property version : Integer

shared singleton Class constructor()
	This.version:=1
	
exposed Function info() : Object
	return {version: This.version; epoch: This._meta("epoch"); cursor: This._stableHead(); config: cs.MobileHooks.me.appConfig()}
	
	// Ordered change feed with tombstones. $since = Null returns a baseline cursor.
exposed Function changes($since : Variant; $options : Object) : Object
	var $result; $visible; $wanted : Object
	var $entry : cs.MobileChangesEntity
	var $page : cs.MobileChangesSelection
	var $limit; $end; $from; $floor : Real
	var $name : Text
	$end:=This._stableHead()
	$result:={version: This.version; epoch: This._meta("epoch"); cursor: $end; changes: []; hasMore: False; reset: False; covered: []}
	$limit:=200
	If ($options#Null)
		If ($options.limit#Null)
			$limit:=Num($options.limit)
		End if 
		If ($options.epoch#Null)
			If ($options.epoch#$result.epoch)
				$result.reset:=True
			End if 
		End if 
		If ($options.dataClasses#Null)
			$wanted:={}
			For each ($name; $options.dataClasses)
				$wanted[$name]:=True
				If (This._visibility($name; Null).visible)
					$result.covered.push($name)  // a client must not wait for changes of any other class
				End if 
			End for each 
		End if 
	End if 
	If ($limit<1)
		$limit:=1
	End if 
	If ($limit>1000)
		$limit:=1000
	End if 
	If ($since=Null)
		return $result
	End if 
	$from:=Num($since)
	$floor:=Num(This._meta("changesFloor"))
	If (($from<$floor) | ($from>This._head()))
		$result.reset:=True
	End if 
	If ($result.reset)
		return $result
	End if 
	$page:=ds.MobileChanges.query("ID > :1 and ID <= :2 order by ID asc"; $from; $end)
	If ($page.length>$limit)
		$result.hasMore:=True
		$page:=$page.slice(0; $limit)
	End if 
	$result.cursor:=($page.length>0) ? $page.last().ID : (($end>$from) ? $end : $from)
	$visible:={}
	For each ($entry; $page)
		$name:=$entry.dataClassName
		If ($visible[$name]=Null)
			$visible[$name]:=This._visibility($name; $wanted)
		End if 
		If (This._matches($visible[$name]; $entry.scopeKey))
			$result.changes.push({dataClass: $name; key: $entry.recordKey; operation: $entry.operation; stamp: $entry.ID})
		End if 
	End for each 
	return $result
	
exposed Function registerDevice($device : Object) : Object
	var $entity; $other : cs.MobileDevicesEntity
	var $status : Object
	var $userID : Integer
	$userID:=This._userID()
	If ($device=Null)
		return {success: False; statusText: "Missing device"}
	End if 
	If ((Value type($device.deviceId)#Is text) | (Value type($device.pushToken)#Is text))
		return {success: False; statusText: "deviceId and pushToken are required"}
	End if 
	If ((Length($device.deviceId)<8) | (Length($device.deviceId)>80) | (Length($device.pushToken)>4096))
		return {success: False; statusText: "Invalid deviceId or pushToken"}
	End if 
	$entity:=ds.MobileDevices.query("deviceId === :1"; $device.deviceId).first()
	If ($entity=Null)
		$entity:=ds.MobileDevices.new()
		$entity.deviceId:=$device.deviceId
		$entity.userID:=$userID
	End if 
	If ($entity.userID#$userID)
		This._audit("device-register"; False)
		return {success: False; statusText: "Device belongs to another user"}
	End if 
	// A push token addresses one installation: detach it from any earlier identity.
	For each ($other; ds.MobileDevices.query("pushToken === :1"; $device.pushToken))
		If ($other.deviceId#$device.deviceId)
			$status:=$other.drop()
		End if 
	End for each 
	$entity.pushToken:=$device.pushToken
	$entity.platform:=Substring(String($device.platform); 1; 20)
	$entity.appId:=Substring(String($device.appId); 1; 80)
	$entity.updatedAt:=Timestamp
	$status:=$entity.save()
	This._audit("device-register"; $status.success)
	return {success: $status.success; statusText: ($status.success ? "" : "Device not saved")}
	
exposed Function unregisterDevice($deviceId : Text) : Object
	var $entity : cs.MobileDevicesEntity
	var $status : Object
	$entity:=ds.MobileDevices.query("deviceId === :1 and userID = :2"; $deviceId; This._userID()).first()
	If ($entity=Null)
		return {success: False; statusText: "Unknown device"}
	End if 
	$status:=$entity.drop()
	This._audit("device-unregister"; $status.success)
	return {success: $status.success; statusText: ""}
	
exposed Function actions() : Collection
	return cs.MobileHooks.me.actionDefinitions()
	
	// Idempotent: the same $actionId from the same user returns the recorded outcome.
	// The ledger row and the action's writes share one transaction.
exposed Function runAction($actionId : Text; $name : Text; $params : Object) : Object
	var $row : cs.MobileActionLogEntity
	var $status; $outcome : Object
	var $key : Text
	If ((Length($actionId)<8) | (Length($actionId)>120))
		return {success: False; statusText: "Invalid action id"; replayed: False}
	End if 
	If (cs.MobileHooks.me.actionDefinitions().query("name = :1"; $name).length=0)
		return {success: False; statusText: "Unknown action"; replayed: False}
	End if 
	$key:=String(This._userID())+":"+$actionId
	$row:=ds.MobileActionLog.query("actionKey === :1"; $key).first()
	If ($row#Null)
		If ($row.actionName#$name)
			return {success: False; statusText: "Action id already used"; replayed: False}
		End if 
		return {success: $row.outcome.success; statusText: $row.outcome.statusText; result: $row.outcome.result; replayed: True}
	End if 
	ds.startTransaction()
	$outcome:=Try(cs.MobileHooks.me.runAction($name; $params))
	If ($outcome=Null)
		ds.cancelTransaction()
		This._audit("action:"+$name; False)
		return {success: False; statusText: "Action failed"; replayed: False}
	End if 
	If (Not($outcome.success))
		ds.cancelTransaction()
		This._audit("action:"+$name; False)
		return {success: False; statusText: String($outcome.statusText); replayed: False}
	End if 
	$row:=ds.MobileActionLog.new()
	$row.actionKey:=$key
	$row.actionName:=$name
	$row.outcome:=$outcome
	$row.loggedAt:=Timestamp
	$status:=Try($row.save())  // unique index: a concurrent twin loses here and rolls back
	If ($status=Null)
		$status:={success: False}
	End if 
	If (Not($status.success))
		ds.cancelTransaction()
		return {success: False; statusText: "Action already in progress"; replayed: False}
	End if 
	ds.validateTransaction()
	This._audit("action:"+$name; True)
	return {success: True; statusText: String($outcome.statusText); result: $outcome.result; replayed: False}
	
	// Retention. Clients whose cursor is older than the floor receive reset = True.
exposed Function purgeChanges($keep : Integer) : Object
	var $head; $floor : Real
	var $left : cs.MobileChangesSelection
	$head:=This._head()
	$floor:=$head-(($keep<1) ? 1 : $keep)
	If ($floor<0)
		$floor:=0
	End if 
	This._setMeta("changesFloor"; String($floor))
	$left:=ds.MobileChanges.query("ID <= :1"; $floor).drop()
	return {floor: $floor; head: $head}
	
Function _userID() : Integer
	If (Session=Null)
		return -1
	End if 
	If (Session.storage.mobile=Null)
		return -1
	End if 
	return Session.storage.mobile.userId
	
Function _visibility($dataClass : Text; $wanted : Object) : Object
	var $policy : Object
	If ($wanted#Null)
		If ($wanted[$dataClass]=Null)
			return {visible: False}
		End if 
	End if 
	$policy:=cs.MobileHooks.me.policy($dataClass)
	If ($policy=Null)
		return {visible: False}
	End if 
	If (Not(Session.hasPrivilege($policy.privilege)))
		return {visible: False}
	End if 
	return {visible: True; scope: cs.MobileHooks.me.scopeKey($dataClass)}
	
Function _matches($visibility : Object; $scopeKey : Text) : Boolean
	If (Not($visibility.visible))
		return False
	End if 
	If ($visibility.scope="*")
		return True
	End if 
	return ($scopeKey="") | ($scopeKey=$visibility.scope)
	
Function _head() : Real
	var $last : cs.MobileChangesEntity
	$last:=ds.MobileChanges.all().orderBy("ID desc").first()
	return ($last=Null) ? Num(This._meta("changesFloor")) : $last.ID
	
	// Sequence numbers are taken before commit, so a recent gap may still be filled
	// by a running transaction. Never hand out a cursor beyond such a gap.
Function _stableHead() : Real
	var $recent : cs.MobileChangesSelection
	var $entry; $before : cs.MobileChangesEntity
	var $previous; $floor : Real
	$floor:=Num(This._meta("changesFloor"))
	$recent:=ds.MobileChanges.query("loggedAt >= :1 order by ID asc"; This._now()-10)
	If ($recent.length=0)
		return This._head()
	End if 
	$before:=ds.MobileChanges.query("ID < :1 order by ID desc"; $recent.first().ID).first()
	$previous:=($before=Null) ? $floor : $before.ID
	For each ($entry; $recent)
		If ($entry.ID>($previous+1))
			return $previous
		End if 
		$previous:=$entry.ID
	End for each 
	return $previous
	
Function _meta($name : Text) : Text
	var $entity : cs.MobileMetaEntity
	$entity:=ds.MobileMeta.query("metaName === :1"; $name).first()
	return ($entity=Null) ? "" : String($entity.metaValue)
	
Function _setMeta($name : Text; $value : Text)
	var $entity : cs.MobileMetaEntity
	var $status : Object
	$entity:=ds.MobileMeta.query("metaName === :1"; $name).first()
	If ($entity=Null)
		$entity:=ds.MobileMeta.new()
		$entity.metaName:=$name
	End if 
	$entity.metaValue:=$value
	$status:=$entity.save()
	
Function _audit($event : Text; $success : Boolean)
	var $entry : cs.MobileAuditEntity
	var $status : Object
	$entry:=ds.MobileAudit.new()
	$entry.loggedAt:=Timestamp
	$entry.userLogin:=(Session.storage.mobile=Null) ? "" : Session.storage.mobile.login
	$entry.eventName:=Substring($event; 1; 60)
	$entry.success:=$success
	$status:=$entry.save()
	
Function _now() : Real
	return ((Current date-!1970-01-01!)*86400)+(Current time+0)
