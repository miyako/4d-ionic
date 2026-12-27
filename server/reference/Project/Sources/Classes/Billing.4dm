// Plain shared singleton used by the SDK's singleton tests.
property issued : Integer

shared singleton Class constructor()
	This.issued:=0
	
exposed shared Function issueInvoice($orderKey : Integer) : Object
	This.issued:=This.issued+1
	return {invoice: "INV-"+String($orderKey); issued: This.issued}
