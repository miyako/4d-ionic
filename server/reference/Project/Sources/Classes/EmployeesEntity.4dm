Class extends Entity

exposed Alias employerName employer.name

exposed Function get fullName() : Text
	return String(This.firstName)+" "+String(This.lastName)
	
exposed Function greet($greeting : Text) : Text
	return $greeting+", "+This.fullName
	
Function event validateSave($event : Object) : Object
	If (This.salary#Null)
		If (This.salary<0)
			return {errCode: 4001; message: "Salary cannot be negative"; extraDescription: {field: "salary"}; seriousError: False}
		End if 
	End if 
	If (Session#Null)
		If (Session.storage.mobile#Null)
			If (Not(Session.hasPrivilege("refAdmin")))
				If (Num(This.companyID)#Session.storage.mobile.companyID)
					return {errCode: 4003; message: "Employee is outside your company"; seriousError: False}
				End if 
			End if 
		End if 
	End if 
	return Null
