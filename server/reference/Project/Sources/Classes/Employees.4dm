Class extends DataClass

// Authorised scope: staff see their own company, whatever filter the client sends.
Function event restrict() : cs.EmployeesSelection
	If (Session=Null)  // no session: trusted server process
		return This.all()
	End if 
	Case of 
		: (Session.info.type="storedProcedure")  // server-side processes, including startup
			return This.all()
		: (Session.hasPrivilege("refAdmin"))
			return This.all()
		: (Session.storage.mobile#Null)
			return This.query("companyID = :1"; Session.storage.mobile.companyID)
	End case 
	return This.newSelection()  // unknown kinds of session see nothing
	
exposed Function getByCompany($companyID : Integer) : cs.EmployeesSelection
	return This.query("companyID = :1 order by ID"; $companyID)
	
exposed Function findByRef($clientRef : Text) : cs.EmployeesEntity
	return This.query("clientRef === :1"; $clientRef).first()
	
exposed Function describe($employee : cs.EmployeesEntity; $suffix : Text) : Text
	return $employee.lastName+$suffix
	
exposed Function sumSalaries($selection : cs.EmployeesSelection) : Real
	return $selection.sum("salary")
