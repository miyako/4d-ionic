Class extends DataStoreImplementation

exposed Function authentify($credentials : Object) : Object
	return cs.MobileAuth.me.authenticate($credentials)
	
exposed Function logout() : Object
	Use (Session.storage)
		Session.storage.mobile:=Null
	End use 
	return {success: Session.clearPrivileges()}
	
exposed Function whoami() : Object
	return {login: Session.storage.mobile.login; role: Session.storage.mobile.role; guest: Session.isGuest(); sessionType: Session.info.type}
	
	// Returns its arguments unchanged: proves positional JSON parameter handling.
exposed Function echo($a : Variant; $b : Variant; $c : Variant) : Object
	return {a: $a; b: $b; c: $c; count: Count parameters}
	
exposed Function getDashboardStatistics($year : Integer) : Object
	return {year: $year; employees: ds.Employees.all().length; companies: ds.Companies.all().length}
	
exposed Function failOnPurpose()
	throw({errCode: 9001; message: "Deliberate failure"; componentSignature: "REFS"})
	
exposed onHTTPGet Function ping($value : Text) : Text
	return "pong "+$value
