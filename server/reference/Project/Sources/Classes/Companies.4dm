Class extends DataClass

exposed Function countByCity($city : Text) : Integer
	return This.query("city === :1"; $city).length
