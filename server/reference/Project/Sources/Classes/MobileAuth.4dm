// Companion authentication. Reached only through ds.authentify(), which is the
// single function a guest REST session may call in force-login mode.
// Every branch answers {success; statusText; verify; userInfo}.
shared singleton Class constructor()
	
Function authenticate($credentials : Object) : Object
	var $kind : Text
	If ($credentials=Null)
		return This._refuse("Missing credentials")
	End if 
	$kind:=($credentials.kind=Null) ? "password" : This._text($credentials.kind)
	Case of 
		: ($kind="password")
			return This._password($credentials)
		: ($kind="mobile")
			return This._mobile($credentials)
		: ($kind="verify")
			return This._verify($credentials)
		: ($kind="guest")
			return This._guest()
	End case 
	return This._refuse("Unsupported authentication kind")
	
Function _password($credentials : Object) : Object
	var $user : cs.MobileUsersEntity
	var $login; $password : Text
	var $ok : Boolean
	$login:=This._text($credentials.name)
	$password:=This._text($credentials.password)
	// "===" treats @ literally. With "=" a login of "@" would match any user.
	$user:=ds.MobileUsers.query("login === :1"; $login).first()
	If ($user=Null)
		$ok:=Verify password hash($password; This._decoyHash())  // same cost as a real check
		This._audit($login; "login"; False; "unknown user")
		return This._refuse("Invalid credentials")
	End if 
	If (This._isLocked($user))
		This._audit($login; "login"; False; "locked")
		return This._refuse("Invalid credentials")
	End if 
	$ok:=Verify password hash($password; $user.passwordHash)
	If (Not($ok))
		This._recordFailure($user)
		This._audit($login; "login"; False; "wrong password")
		return This._refuse("Invalid credentials")
	End if 
	This._audit($login; "login"; True; "password")
	return This._open($user)
	
	// Step 1 of the e-mail flow. The answer never reveals whether the address exists.
Function _mobile($credentials : Object) : Object
	var $user : cs.MobileUsersEntity
	var $email; $code; $hash : Text
	$email:=This._text($credentials.email)
	$user:=ds.MobileUsers.query("email === :1"; $email).first()
	$code:=This._newCode()
	$hash:=Generate password hash($code)
	Use (Session.storage)
		Session.storage.mobilePending:=New shared object("email"; $email; "hash"; $hash; "expiresAt"; This._now()+600)
	End use 
	This._audit($email; "verify-requested"; $user#Null; "")
	If ($user#Null)
		If (Not(This._isLocked($user)))
			cs.MobileHooks.me.deliverCode($email; $code)
		End if 
	End if 
	return {success: False; statusText: "Verification code sent"; verify: True; userInfo: Null}
	
	// Step 2: the code is only valid in the session that requested it.
Function _verify($credentials : Object) : Object
	var $user : cs.MobileUsersEntity
	var $pending : Object
	var $email : Text
	$email:=This._text($credentials.email)
	$pending:=Session.storage.mobilePending
	If ($pending=Null)
		return This._refuse("Invalid or expired code")
	End if 
	If (($pending.email#$email) | ($pending.expiresAt<This._now()))
		return This._refuse("Invalid or expired code")
	End if 
	$user:=ds.MobileUsers.query("email === :1"; $email).first()
	If ($user=Null)
		return This._refuse("Invalid or expired code")
	End if 
	If (This._isLocked($user))
		return This._refuse("Invalid or expired code")
	End if 
	If (Not(Verify password hash(This._text($credentials.code); $pending.hash)))
		This._recordFailure($user)
		This._audit($email; "verify"; False; "wrong code")
		return This._refuse("Invalid or expired code")
	End if 
	Use (Session.storage)
		Session.storage.mobilePending:=Null
	End use 
	This._audit($email; "verify"; True; "")
	return This._open($user)
	
Function _guest() : Object
	var $ok : Boolean
	If (Not(cs.MobileHooks.me.allowsGuest()))
		return This._refuse("Guest access is disabled")
	End if 
	This._audit("guest"; "login"; True; "guest")
	$ok:=Session.clearPrivileges()
	If (Not(Session.setPrivileges({roles: "guest"; userName: "guest"})))
		return This._refuse("No session available")
	End if 
	Use (Session.storage)
		Session.storage.mobile:=New shared object("userId"; 0; "login"; "guest"; "role"; "guest"; "companyID"; 0)
	End use 
	return {success: True; statusText: ""; verify: False; userInfo: {userId: "0"; login: "guest"; displayName: "Guest"; role: "guest"}}
	
Function _open($user : cs.MobileUsersEntity) : Object
	var $info : Object
	var $ok : Boolean
	var $status : Object
	$user.failedCount:=0
	$user.lockedUntil:=0
	$status:=$user.save(dk auto merge)
	$info:={userId: String($user.ID); login: $user.login; displayName: $user.displayName; role: $user.roleName; companyID: $user.companyID}
	// setPrivileges() ADDS to what the session has: without this, a user who logs in after an
	// administrator on the same session would keep the administrator's rights.
	$ok:=Session.clearPrivileges()
	If (Not(Session.setPrivileges({roles: $user.roleName; userName: $user.login})))
		return This._refuse("No session available")
	End if 
	Use (Session.storage)
		Session.storage.mobile:=New shared object("userId"; $user.ID; "login"; $user.login; "role"; $user.roleName; "companyID"; $user.companyID)
	End use 
	return {success: True; statusText: ""; verify: False; userInfo: $info}
	
Function _refuse($reason : Text) : Object
	return {success: False; statusText: $reason; verify: False; userInfo: Null}
	
Function _isLocked($user : cs.MobileUsersEntity) : Boolean
	If ($user.lockedUntil=Null)
		return False
	End if 
	return $user.lockedUntil>This._now()
	
Function _recordFailure($user : cs.MobileUsersEntity)
	var $status : Object
	$user.failedCount:=(($user.failedCount=Null) ? 0 : $user.failedCount)+1
	If ($user.failedCount>=5)
		$user.lockedUntil:=This._now()+60
		$user.failedCount:=0
	End if 
	$status:=$user.save(dk auto merge)
	
Function _audit($login : Text; $event : Text; $success : Boolean; $detail : Text)
	var $entry : cs.MobileAuditEntity
	var $status : Object
	$entry:=ds.MobileAudit.new()
	$entry.loggedAt:=Timestamp
	$entry.userLogin:=Substring($login; 1; 80)
	$entry.eventName:=$event
	$entry.success:=$success
	$entry.detail:=$detail
	$status:=$entry.save()
	
	// Six digits taken from a random (v4) UUID.
Function _newCode() : Text
	var $digest; $code : Text
	var $i : Integer
	$digest:=Generate digest(Generate UUID+Generate UUID; SHA256 digest)
	$code:=""
	For ($i; 1; Length($digest))
		If (Length($code)<6)
			If (Position(Substring($digest; $i; 1); "0123456789")>0)
				$code:=$code+Substring($digest; $i; 1)
			End if 
		End if 
	End for 
	While (Length($code)<6)
		$code:=$code+"0"
	End while 
	return $code
	
Function _decoyHash() : Text
	If (Storage.mobileDecoy=Null)
		Use (Storage)
			Storage.mobileDecoy:=New shared object("hash"; Generate password hash(Generate UUID))
		End use 
	End if 
	return Storage.mobileDecoy.hash
	
Function _text($value : Variant) : Text
	return (Value type($value)=Is text) ? $value : ""
	
Function _now() : Real
	return ((Current date-!1970-01-01!)*86400)+(Current time+0)
